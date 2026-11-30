import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { z } from "zod";
import { getDb, getMainClient, type Db } from "../supabase.js";
import {
  CreateIncomeSchema,
  UpdateIncomeSchema,
  CreateExpenseSchema,
  UpdateExpenseSchema,
  CreateInvoiceSchema,
  UpdateInvoiceSchema,
  RecordInvoicePaymentSchema,
} from "../schemas.js";
import { toCamelCase, toSnakeCase, handleError } from "../utils.js";
import { localDateISO } from "../lib/dates.js";
import { registerDomain } from "../lib/actions.js";

type InvoiceRow = Record<string, unknown>;

/** "FS-INV-0007", "0007" and a uuid all name the same invoice. */
async function loadInvoice(db: Db, ref: string): Promise<InvoiceRow> {
  const isRef = /^(fs-?inv-?)?0*\d+$/i.test(ref.trim());
  // No workspace filter: `db` is the actor's session (RLS scopes it) or the
  // service key reading a single-workspace install. A hand-written `user_id`
  // filter would hide an invoice another member created.
  const base = db.from("invoices").select("*");
  const { data, error } = isRef
    ? await base.eq("number_seq", Number(ref.replace(/\D/g, ""))).maybeSingle()
    : await base.eq("id", ref).maybeSingle();
  if (error) throw error;
  if (!data) {
    throw new Error(
      `No invoice matches "${ref}" in this workspace. List them with framestudio_find type=invoice.`
    );
  }
  return data as InvoiceRow;
}

function invoiceRef(row: InvoiceRow): string {
  return `FS-INV-${String(Number(row.number_seq ?? 0)).padStart(4, "0")}`;
}

export function registerFinanceTools(server: McpServer) {
  // ── Income ───────────────────────────────────────────────────────────────
  server.registerTool(
    "framestudio_create_income",
    {
      title: "Create Income",
      description: "Record a new income payment received.",
      inputSchema: CreateIncomeSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = await getDb();
        const row = toSnakeCase(params);
        const { data, error } = await db.from("income").insert(row).select().single();
        if (error) throw error;
        return { content: [{ type: "text", text: `Income recorded:\n${JSON.stringify(toCamelCase(data), null, 2)}` }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_update_income",
    {
      title: "Update Income",
      description: "Fix a typo on an income record. Only pass fields you want to change.",
      inputSchema: UpdateIncomeSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = await getDb();
        const { id, ...rest } = params;
        const row = toSnakeCase(rest);
        const { data, error } = await db.from("income").update(row).eq("id", id).select().single();
        if (error) throw error;
        return { content: [{ type: "text", text: `Income updated:\n${JSON.stringify(toCamelCase(data), null, 2)}` }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  // ── Expenses ─────────────────────────────────────────────────────────────
  server.registerTool(
    "framestudio_create_expense",
    {
      title: "Create Expense",
      description: "Record a new business expense.",
      inputSchema: CreateExpenseSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = await getDb();
        const row = toSnakeCase(params);
        const { data, error } = await db.from("expenses").insert(row).select().single();
        if (error) throw error;
        return { content: [{ type: "text", text: `Expense recorded:\n${JSON.stringify(toCamelCase(data), null, 2)}` }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_update_expense",
    {
      title: "Update Expense",
      description: "Fix a typo on an expense record. Only pass fields you want to change.",
      inputSchema: UpdateExpenseSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = await getDb();
        const { id, ...rest } = params;
        const row = toSnakeCase(rest);
        const { data, error } = await db.from("expenses").update(row).eq("id", id).select().single();
        if (error) throw error;
        return { content: [{ type: "text", text: `Expense updated:\n${JSON.stringify(toCamelCase(data), null, 2)}` }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  // ── Invoices (one tool, three actions) ───────────────────────────────────
  registerDomain(server, {
    name: "framestudio_invoice",
    title: "Invoice",
    description: `Invoices and the money against them. amount is the invoice total; amount_paid is what has actually arrived. Status is derived from payments - draft, sent, partial, paid, overdue, cancelled - and "overdue" is computed at read time, never stored. Listing is framestudio_find type=invoice.`,
    actions: {
      create: {
        summary: "Create an invoice in draft (amount is the total)",
        schema: CreateInvoiceSchema,
        run: async (params) => {
          const p = params as z.infer<typeof CreateInvoiceSchema>;
          const db = await getDb();
          const row = toSnakeCase(p);
          const { data, error } = await db.from("invoices").insert(row).select().single();
          if (error) throw error;
          return {
            content: [{ type: "text", text: `Invoice created:\n${JSON.stringify(toCamelCase(data), null, 2)}` }],
          };
        },
      },

      update: {
        summary: "Edit an invoice; status may be draft / sent / cancelled, never paid",
        schema: UpdateInvoiceSchema,
        run: async (params) => {
          const p = params as z.infer<typeof UpdateInvoiceSchema>;
          const db = await getDb();
          const { id, ...rest } = p;

          // Marking an invoice paid used to write `status` and `paid_at` and stop
          // there: no payment row, no income row, so the invoice said paid and the
          // revenue charts never saw the money. The database has one correct path.
          if (rest.status === "paid" || rest.status === "partial") {
            throw new Error(
              `Refusing to set status '${rest.status}' directly: that records no payment and no income, ` +
                `so the invoice and the revenue charts disagree. Use action "payment" with the amount ` +
                `that actually arrived - it writes the payment, rolls amount_paid up and flips the status itself.`
            );
          }
          if (rest.paidAt) {
            throw new Error(`paidAt only means something on a payment. Use action "payment" with its paidAt.`);
          }
          if (Object.keys(rest).length === 0) throw new Error("Nothing to change: pass at least one field.");

          const row = toSnakeCase(rest);
          const { data, error } = await db.from("invoices").update(row).eq("id", id).select().single();
          if (error) throw error;
          return {
            content: [{ type: "text", text: `Invoice updated:\n${JSON.stringify(toCamelCase(data), null, 2)}` }],
          };
        },
      },

      payment: {
        summary: "Record money that arrived (writes payment + income; idempotent on reference)",
        schema: RecordInvoicePaymentSchema,
        run: async (params) => {
          const p = params as z.infer<typeof RecordInvoicePaymentSchema>;
          // Two clients on purpose: the actor's session finds the invoice (RLS
          // scopes it to this workspace), and record_invoice_payment() - granted
          // to service_role only, because it is the money path - runs on the
          // service key. Each does what the other cannot.
          const reader = await getDb();
          const invoice = await loadInvoice(reader, p.invoice);

          if (invoice.status === "cancelled") {
            throw new Error(`${invoiceRef(invoice)} is cancelled; a payment cannot be recorded against it.`);
          }
          if (invoice.status === "paid") {
            throw new Error(
              `${invoiceRef(invoice)} is already paid (${Number(invoice.amount_paid ?? 0)} of ${Number(invoice.amount ?? 0)}). ` +
                `Recording more would overstate the invoice; check the payments before adding anything.`
            );
          }

          const { data, error } = await getMainClient().rpc("record_invoice_payment", {
            p_invoice_id: invoice.id,
            p_amount: p.amount,
            p_reference: p.reference ?? null,
            p_method: p.method,
            p_paid_at: p.paidAt ?? new Date().toISOString(),
          });
          if (error) throw error;

          const result = (data ?? {}) as { duplicate?: boolean };
          const { data: after, error: readError } = await reader
            .from("invoices")
            .select("number_seq,client_name,amount,amount_paid,status,due")
            .eq("id", invoice.id as string)
            .single();
          if (readError) throw readError;

          const balance = Math.max(Number(after.amount ?? 0) - Number(after.amount_paid ?? 0), 0);
          const lead = result.duplicate
            ? `That reference was already recorded, so nothing was added (a retried call is a no-op).`
            : `Recorded KES ${p.amount.toLocaleString()} against ${invoiceRef(invoice)} (${after.client_name}) by ${p.method}.`;

          return {
            content: [
              {
                type: "text",
                text:
                  `${lead}\n\n` +
                  `Paid ${Number(after.amount_paid ?? 0).toLocaleString()} of ${Number(after.amount ?? 0).toLocaleString()} - ` +
                  `${after.status}${balance > 0 ? `, ${balance.toLocaleString()} still outstanding` : ", settled"}` +
                  `${String(after.due ?? "") && String(after.status) !== "paid" ? `, due ${String(after.due).slice(0, 10)} (today is ${localDateISO()})` : ""}. ` +
                  `An income row was written, so the revenue charts now include it.`,
              },
            ],
          };
        },
      },
    },
  });
}
