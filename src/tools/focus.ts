import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { getMainClient } from "../supabase.js";
import {
  ListFocusItemsSchema,
  CreateFocusItemSchema,
  UpdateFocusItemSchema,
  DeleteFocusItemSchema,
  ChangeFocusStatusSchema,
} from "../schemas.js";
import { toCamelCase, toSnakeCase, handleError, AUTH_USER_ID } from "../utils.js";

export function registerFocusTools(server: McpServer) {
  server.registerTool(
    "framestudio_list_focus_items",
    {
      title: "List Focus Items",
      description: `List focus board tasks (kanban). Filter by status (todo/in_progress/done), priority (high/medium/low), or project.`,
      inputSchema: ListFocusItemsSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        let query = db.from("focus_items").select("*").eq("user_id", AUTH_USER_ID);
        if (params.status) query = query.eq("status", params.status);
        if (params.priority) query = query.eq("priority", params.priority);
        if (params.project) query = query.ilike("project", `%${params.project}%`);
        query = query.order("created_at", { ascending: false }).range(params.offset, params.offset + params.limit - 1);
        const { data, error } = await query;
        if (error) throw error;
        return { content: [{ type: "text", text: JSON.stringify(toCamelCase(data), null, 2) }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_create_focus_item",
    {
      title: "Create Focus Item",
      description: "Add a new task to the focus board.",
      inputSchema: CreateFocusItemSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        const isDone = params.status === "done";
        const row = toSnakeCase({
          ...params,
          userId: AUTH_USER_ID,
          // workspace_id is NOT NULL DEFAULT current_workspace(), and that
          // function reads auth.uid() — which is NULL under the secret key, so
          // the default evaluates to NULL and the insert fails on the NOT NULL
          // constraint. Set it explicitly; the owner's workspace is their own
          // id (there is no workspaces table).
          workspaceId: AUTH_USER_ID,
          completed: isDone,
          // Mirror the dashboard's normalizeTaskData: completed_at tracks WHEN a
          // task was finished (weekly completion chart reads it).
          completedAt: isDone ? new Date().toISOString() : null,
        });
        const { data, error } = await db.from("focus_items").insert(row).select().single();
        if (error) throw error;
        return { content: [{ type: "text", text: `Focus item created:\n${JSON.stringify(toCamelCase(data), null, 2)}` }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_update_focus_item",
    {
      title: "Update Focus Item",
      description: "Update a focus board task. Only pass fields you want to change.",
      inputSchema: UpdateFocusItemSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        const { id, ...rest } = params;
        const update: Record<string, unknown> = toSnakeCase(rest);
        if (rest.status !== undefined) {
          const isDone = rest.status === "done";
          update.completed = isDone;
          update.completed_at = isDone ? new Date().toISOString() : null;
        }
        const { data, error } = await db.from("focus_items").update(update).eq("id", id).select().single();
        if (error) throw error;
        return { content: [{ type: "text", text: `Focus item updated:\n${JSON.stringify(toCamelCase(data), null, 2)}` }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_delete_focus_item",
    {
      title: "Delete Focus Item",
      description: "Delete a focus board task.",
      inputSchema: DeleteFocusItemSchema,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        const { error } = await db.from("focus_items").delete().eq("id", params.id);
        if (error) throw error;
        return { content: [{ type: "text", text: `Focus item ${params.id} deleted.` }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_change_focus_status",
    {
      title: "Change Focus Status",
      description: "Move a focus item to a different kanban column (todo/in_progress/done).",
      inputSchema: ChangeFocusStatusSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        const isDone = params.status === "done";
        const { data, error } = await db
          .from("focus_items")
          .update({
            status: params.status,
            completed: isDone,
            completed_at: isDone ? new Date().toISOString() : null,
          })
          .eq("id", params.id)
          .select()
          .single();
        if (error) throw error;
        return { content: [{ type: "text", text: `Status changed to ${params.status}:\n${JSON.stringify(toCamelCase(data), null, 2)}` }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );
}
