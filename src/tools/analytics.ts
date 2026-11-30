import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { getMainClient } from "../supabase.js";
import { DashboardSummarySchema } from "../schemas.js";
import { toCamelCase, handleError, AUTH_USER_ID } from "../utils.js";

const OUTSTANDING_STATUSES = ["sent", "partial", "overdue"];

export function registerAnalyticsTools(server: McpServer) {
  server.registerTool(
    "framestudio_dashboard_summary",
    {
      title: "Dashboard Summary",
      description:
        "One-call business snapshot: totalRevenue (income), totalPaid (invoice amount_paid), totalOutstanding (derived from invoices: amount - amount_paid, floored at 0), counts (clients/invoices/tasks/links), outstandingInvoices[], best/worst month. Mirrors the dashboard's allTimeStats + money-truth helpers.",
      inputSchema: DashboardSummarySchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      try {
        const db = getMainClient();
        const [incomeRes, invoiceRes, clientRes, focusRes, linkRes] = await Promise.all([
          db.from("income").select("amount,date,client_name,service_type").eq("user_id", AUTH_USER_ID),
          db.from("invoices").select("id,client_name,amount,amount_paid,status,issued,due").eq("user_id", AUTH_USER_ID),
          db.from("clients").select("id").eq("user_id", AUTH_USER_ID),
          db.from("focus_items").select("id,status").eq("user_id", AUTH_USER_ID),
          db.from("links").select("id").eq("user_id", AUTH_USER_ID),
        ]);
        const err = incomeRes.error || invoiceRes.error || clientRes.error || focusRes.error || linkRes.error;
        if (err) throw err;

        const income = toCamelCase(incomeRes.data || []);
        const invoices = toCamelCase(invoiceRes.data || []);

        const totalRevenue = income.reduce((s: number, i: { amount?: number }) => s + (Number(i.amount) || 0), 0);

        const outstandingInvoices = (invoices as Array<{
          status: string;
          amount: number;
          amountPaid: number | null;
          clientName: string;
        }>)
          .filter((inv) => OUTSTANDING_STATUSES.includes(inv.status))
          .map((inv) => {
            const amount = Number(inv.amount) || 0;
            // amount_paid is the truth once a payment was recorded: the payments
            // table rolls up into it. The client-income heuristic is only a
            // fallback for rows that predate the payments table, which is what
            // the dashboard's lib/utils.js does too.
            const recorded = Number(inv.amountPaid) || 0;
            const paid =
              recorded > 0
                ? recorded
                : inv.status === "partial"
                  ? income
                      .filter((i: { clientName?: string }) => i.clientName === inv.clientName)
                      .reduce((s: number, i: { amount?: number }) => s + (Number(i.amount) || 0), 0)
                  : 0;
            return { ...inv, outstanding: Math.max(amount - paid, 0) };
          });
        const totalOutstanding = outstandingInvoices.reduce((s, inv) => s + inv.outstanding, 0);
        const totalPaid = (invoices as Array<{ amountPaid: number | null }>).reduce(
          (s, inv) => s + (Number(inv.amountPaid) || 0),
          0
        );

        const byMonth: Record<string, number> = {};
        income.forEach((i: { date?: string; amount?: number }) => {
          const m = i.date ? String(i.date).slice(0, 7) : "unknown";
          byMonth[m] = (byMonth[m] || 0) + (Number(i.amount) || 0);
        });
        const months = Object.entries(byMonth).sort(([a], [b]) => a.localeCompare(b));
        const best = months.reduce((b, m) => (m[1] > b[1] ? m : b), ["", 0] as [string, number]);
        const worst = months.reduce((w, m) => (m[1] < w[1] ? m : w), ["", Infinity] as [string, number]);

        const tasks = (focusRes.data || []) as Array<{ status: string }>;
        const summary = {
          totalRevenue,
          totalPaid,
          totalOutstanding,
          totalClients: (clientRes.data || []).length,
          totalInvoices: (invoiceRes.data || []).length,
          totalTasks: tasks.length,
          tasksCompleted: tasks.filter((t) => t.status === "done").length,
          totalLinks: (linkRes.data || []).length,
          outstandingInvoices,
          bestMonth: { month: best[0], revenue: best[0] ? best[1] : 0 },
          worstMonth: { month: worst[0], revenue: worst[0] && worst[1] !== Infinity ? worst[1] : 0 },
        };
        return { content: [{ type: "text", text: JSON.stringify(summary, null, 2) }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );
}
