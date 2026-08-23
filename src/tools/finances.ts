import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { getMainClient } from "../supabase.js";
import {
  ListIncomeSchema,
  CreateIncomeSchema,
  ListExpensesSchema,
  CreateExpenseSchema,
  ListInvoicesSchema,
  CreateInvoiceSchema,
  UpdateInvoiceSchema,
} from "../schemas.js";
import { toCamelCase, toSnakeCase, handleError, AUTH_USER_ID } from "../utils.js";

export function registerFinanceTools(server: McpServer) {
  // ── Income ───────────────────────────────────────────────────────────────
  server.registerTool(
    "framestudio_list_income",
    {
      title: "List Income",
      description: "List income records (read-only for safety).",
      inputSchema: ListIncomeSchema.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        const { data, error } = await db
          .from("income")
          .select("*")
          .eq("user_id", AUTH_USER_ID)
          .order("date", { ascending: false })
          .range(params.offset, params.offset + params.limit - 1);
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
      inputSchema: CreateIncomeSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        const row = toSnakeCase({ ...params, userId: AUTH_USER_ID });
        const { data, error } = await db.from("income").insert(row).select().single();
        if (error) throw error;
        return { content: [{ type: "text", text: `Income recorded:\n${JSON.stringify(toCamelCase(data), null, 2)}` }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  // ── Expenses ─────────────────────────────────────────────────────────────
  server.registerTool(
    "framestudio_list_expenses",
    {
      title: "List Expenses",
      description: "List expenses. Optionally filter by category.",
      inputSchema: ListExpensesSchema.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        let query = db.from("expenses").select("*").eq("user_id", AUTH_USER_ID);
        if (params.category) query = query.eq("category", params.category);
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
      inputSchema: CreateExpenseSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        const row = toSnakeCase({ ...params, userId: AUTH_USER_ID });
        const { data, error } = await db.from("expenses").insert(row).select().single();
        if (error) throw error;
        return { content: [{ type: "text", text: `Expense recorded:\n${JSON.stringify(toCamelCase(data), null, 2)}` }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  // ── Invoices ─────────────────────────────────────────────────────────────
  server.registerTool(
    "framestudio_list_invoices",
    {
      title: "List Invoices",
      description: "List invoices. Optionally filter by status.",
      inputSchema: ListInvoicesSchema.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        let query = db.from("invoices").select("*").eq("user_id", AUTH_USER_ID);
        if (params.status) query = query.eq("status", params.status);
        query = query.order("created_at", { ascending: false }).range(params.offset, params.offset + params.limit - 1);
        const { data, error } = await query;
        if (error) throw error;
        return { content: [{ type: "text", text: JSON.stringify(toCamelCase(data), null, 2) }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_create_invoice",
    {
      title: "Create Invoice",
      description: "Create a new invoice.",
      inputSchema: CreateInvoiceSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        const row = toSnakeCase({ ...params, userId: AUTH_USER_ID });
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
      description: "Update invoice status or mark as paid.",
      inputSchema: UpdateInvoiceSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        const { id, ...rest } = params;
        const row = toSnakeCase(rest);
        if (rest.status === "paid" && !rest.paidAt) row.paid_at = new Date().toISOString();
        const { data, error } = await db.from("invoices").update(row).eq("id", id).select().single();
        if (error) throw error;
        return { content: [{ type: "text", text: `Invoice updated:\n${JSON.stringify(toCamelCase(data), null, 2)}` }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );
}
