import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { getDb, getMainClient, type Db } from "../supabase.js";
import {
  ListIncomeSchema,
  CreateIncomeSchema,
  UpdateIncomeSchema,
  ListExpensesSchema,
  CreateExpenseSchema,
  UpdateExpenseSchema,
  ListInvoicesSchema,
  GetInvoiceSchema,
  CreateInvoiceSchema,
  UpdateInvoiceSchema,
  RecordInvoicePaymentSchema,
} from "../schemas.js";
import { toCamelCase, toSnakeCase, handleError } from "../utils.js";
import { localDateISO } from "../lib/dates.js";

type InvoiceRow = Record<string, unknown>;

/** "FS-INV-0007", "0007" and a uuid all name the same invoice. */
async function loadInvoice(
  db: Db,
  ref: string
): Promise<InvoiceRow> {
  const isRef = /^(fs-?inv-?)?0*\d+$/i.test(ref.trim());
  // No workspace filter: `db` is either the actor's session (RLS scopes it) or
  // the service key reading a single-workspace install. A hand-written
  // `user_id` filter would hide an invoice another member created.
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
import { searchTerm } from "../lib/filter.js";

export function registerFinanceTools(server: McpServer) {
  // ── Income ───────────────────────────────────────────────────────────────
  server.registerTool(
    "framestudio_list_income",
    {
      title: "List Income",
      description:
        "List income records. Filters: clientName (partial), serviceType, dateFrom/dateTo (ISO).",
      inputSchema: ListIncomeSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = await getDb();
        let query = db.from("income").select("*");
        if (params.clientName) query = query.ilike("client_name", `%${params.clientName}%`);
        if (params.serviceType) query = query.eq("service_type", params.serviceType);
        if (params.dateFrom) query = query.gte("date", params.dateFrom);
        if (params.dateTo) query = query.lte("date", params.dateTo);
        query = query
          .order("date", { ascending: false })
          .range(params.offset, params.offset + params.limit - 1);
        const { data, error } = await query;
        if (error) throw error;
        return { content: [{ type: "text", text: JSON.stringify(toCamelCase(data), null, 2) }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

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
    "framestudio_list_expenses",
    {
      title: "List Expenses",
      description:
        "List expenses. Filters: category, dateFrom/dateTo (ISO), search on description.",
      inputSchema: ListExpensesSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = await getDb();
        let query = db.from("expenses").select("*");
        if (params.category) query = query.eq("category", params.category);
        if (params.dateFrom) query = query.gte("date", params.dateFrom);
        if (params.dateTo) query = query.lte("date", params.dateTo);
        if (params.search) query = query.ilike("description", `%${params.search}%`);
        query = query.order("date", { ascending: false }).range(params.offset, params.offset + params.limit - 1);
        const { data, error } = await query;
        if (error) throw error;
        return { content: [{ type: "text", text: JSON.stringify(toCamelCase(data), null, 2) }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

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

  // ── Invoices ─────────────────────────────────────────────────────────────
  server.registerTool(
    "framestudio_list_invoices",
    {
      title: "List Invoices",
      description:
        "List invoices. Filters: status, clientName (partial), overdueOnly (past due + unpaid).",
      inputSchema: ListInvoicesSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = await getDb();
        // A list is a list: the line items and notes belong to get_invoice.
        let query = db
          .from("invoices")
          .select("id,number_seq,client_name,client_email,amount,amount_paid,status,issued,due,sent_at,created_at,job_id")
          ;
        if (params.status) query = query.eq("status", params.status);
        if (params.clientName) query = query.ilike("client_name", `%${params.clientName}%`);
        if (params.overdueOnly) {
          // `due` is a DATE; comparing it to a UTC timestamp put a Nairobi user's
          // "due today" invoices into overdue after 21:00.
          query = query
            .lt("due", localDateISO())
            .not("status", "in", "(paid,cancelled)");
        }
        query = query.order("created_at", { ascending: false }).range(params.offset, params.offset + params.limit - 1);
        const { data, error } = await query;
        if (error) throw error;
        const rows = toCamelCase(data ?? []).map(
          (inv: { numberSeq?: number; amount?: number; amountPaid?: number }) => ({
            ...inv,
            ref: `FS-INV-${String(inv.numberSeq ?? 0).padStart(4, "0")}`,
            balanceDue: Math.max((Number(inv.amount) || 0) - (Number(inv.amountPaid) || 0), 0),
          })
        );
        return { content: [{ type: "text", text: JSON.stringify(rows, null, 2) }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_get_invoice",
    {
      title: "Get Invoice",
      description: "Get a single invoice by ID with all fields.",
      inputSchema: GetInvoiceSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = await getDb();
        const { data, error } = await db.from("invoices").select("*").eq("id", params.id).single();
        if (error) throw error;
        const inv = toCamelCase(data) as { numberSeq?: number; amount?: number; amountPaid?: number };
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  ...inv,
                  ref: `FS-INV-${String(inv.numberSeq ?? 0).padStart(4, "0")}`,
                  balanceDue: Math.max((Number(inv.amount) || 0) - (Number(inv.amountPaid) || 0), 0),
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_create_invoice",
    {
      title: "Create Invoice",
      description: "Create an invoice in draft. amount is the total; money received is recorded later with framestudio_record_invoice_payment, never by setting status.",
      inputSchema: CreateInvoiceSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = await getDb();
        const row = toSnakeCase(params);
        const { data, error } = await db.from("invoices").insert(row).select().single();
        if (error) throw error;
        return { content: [{ type: "text", text: `Invoice created:\n${JSON.stringify(toCamelCase(data), null, 2)}` }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_update_invoice",
    {
      title: "Update Invoice",
      description:
        "Edit an invoice's fields. Status can be draft / sent / cancelled, but NOT paid or partial: money is a payment, not a field. Use framestudio_record_invoice_payment for that.",
      inputSchema: UpdateInvoiceSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = await getDb();
        const { id, ...rest } = params;

        // Marking an invoice paid used to write `status` and `paid_at` and stop
        // there: no payment row, no income row, so the invoice said paid and the
        // revenue charts never saw the money. The database has one correct path.
        if (rest.status === "paid" || rest.status === "partial") {
          throw new Error(
            `Refusing to set status '${rest.status}' directly: that records no payment and no income, ` +
              `so the invoice and the revenue charts disagree. Call framestudio_record_invoice_payment ` +
              `with the amount that actually arrived - it writes the payment, rolls amount_paid up and ` +
              `flips the status itself.`
          );
        }
        if (rest.paidAt) {
          throw new Error(
            "paidAt only means something on a payment. Use framestudio_record_invoice_payment with its paidAt."
          );
        }

        const row = toSnakeCase(rest);
        if (Object.keys(row).length === 0) throw new Error("Nothing to change: pass at least one field.");
        const { data, error } = await db.from("invoices").update(row).eq("id", id).select().single();
        if (error) throw error;
        return { content: [{ type: "text", text: `Invoice updated:\n${JSON.stringify(toCamelCase(data), null, 2)}` }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_record_invoice_payment",
    {
      title: "Record Invoice Payment",
      description: `Record money that actually arrived against an invoice. Runs the dashboard's own record_invoice_payment(): writes the payment row, rolls amount_paid up, flips the invoice to partial or paid, and writes the matching income row the revenue charts read. Repeating the same reference is a no-op, so a retried call cannot double-charge. This is the only correct way to mark an invoice paid.`,
      inputSchema: RecordInvoicePaymentSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        // Two clients on purpose: the actor's session finds the invoice (RLS
        // scopes it to this workspace), and record_invoice_payment() - granted
        // to service_role only, because it is the money path - runs on the
        // service key. Each does what the other cannot.
        const reader = await getDb();
        const invoice = await loadInvoice(reader, params.invoice);

        if (invoice.status === "cancelled") {
          throw new Error(`${invoiceRef(invoice)} is cancelled; a payment cannot be recorded against it.`);
        }
        if (invoice.status === "paid") {
          throw new Error(
            `${invoiceRef(invoice)} is already paid (${Number(invoice.amount_paid ?? 0)} of ${Number(invoice.amount ?? 0)}). ` +
              `Recording more would overstate the invoice; check invoice_payments before adding anything.`
          );
        }

        const { data, error } = await getMainClient().rpc("record_invoice_payment", {
          p_invoice_id: invoice.id,
          p_amount: params.amount,
          p_reference: params.reference ?? null,
          p_method: params.method,
          p_paid_at: params.paidAt ?? new Date().toISOString(),
        });
        if (error) throw error;

        const result = (data ?? {}) as { duplicate?: boolean };
        const { data: after, error: readError } = await reader
          .from("invoices")
          .select("number_seq,client_name,amount,amount_paid,status")
          .eq("id", invoice.id as string)
          .single();
        if (readError) throw readError;

        const balance = Math.max(Number(after.amount ?? 0) - Number(after.amount_paid ?? 0), 0);
        const lead = result.duplicate
          ? `That reference was already recorded, so nothing was added (a retried call is a no-op).`
          : `Recorded KES ${params.amount.toLocaleString()} against ${invoiceRef(invoice)} (${after.client_name}) by ${params.method}.`;

        return {
          content: [
            {
              type: "text",
              text:
                `${lead}\n\n` +
                `Paid ${Number(after.amount_paid ?? 0).toLocaleString()} of ${Number(after.amount ?? 0).toLocaleString()} - ` +
                `${after.status}${balance > 0 ? `, ${balance.toLocaleString()} still outstanding` : ", settled"}. ` +
                `An income row was written, so the revenue charts now include it.`,
            },
          ],
        };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );
}
