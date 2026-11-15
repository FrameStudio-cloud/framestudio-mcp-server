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
        "One-call business snapshot: totalRevenue, totalOutstanding (derived from invoices; partial = amount minus client's recorded income, floored at 0), counts (clients/invoices/tasks/shops/links), outstandingInvoices[], best/worst month. Mirrors the dashboard's allTimeStats + money-truth helpers.",
      inputSchema: DashboardSummarySchema.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      try {
        const db = getMainClient();
        const [incomeRes, invoiceRes, clientRes, focusRes, linkRes] = await Promise.all([
          db.from("income").select("amount,date,client_name,service_type").eq("user_id", AUTH_USER_ID),
          db.from("invoices").select("id,client_name,amount,status,issued,due").eq("user_id", AUTH_USER_ID),
          db.from("clients").select("id").eq("user_id", AUTH_USER_ID),
          db.from("focus_items").select("id,status").eq("user_id", AUTH_USER_ID),
          db.from("links").select("id").eq("user_id", AUTH_USER_ID),
        ]);
        const err = incomeRes.error || invoiceRes.error || clientRes.error || focusRes.error || linkRes.error;
        if (err) throw err;

        const income = toCamelCase(incomeRes.data || []);
        const invoices = toCamelCase(invoiceRes.data || []);

        const totalRevenue = income.reduce((s: number, i: { amount?: number }) => s + (Number(i.amount) || 0), 0);

        const outstandingInvoices = (invoices as Array<{ status: string; amount: number; clientName: string }>)
          .filter((inv) => OUTSTANDING_STATUSES.includes(inv.status))
          .map((inv) => {
            let outstanding = Number(inv.amount) || 0;
            if (inv.status === "partial") {
              const paid = income
                .filter((i: { clientName?: string }) => i.clientName === inv.clientName)
                .reduce((s: number, i: { amount?: number }) => s + (Number(i.amount) || 0), 0);
              outstanding = Math.max(outstanding - paid, 0);
            }
            return { ...inv, outstanding };
          });
        const totalOutstanding = outstandingInvoices.reduce((s, inv) => s + inv.outstanding, 0);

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
