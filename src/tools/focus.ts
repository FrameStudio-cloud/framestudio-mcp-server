import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { z } from "zod";
import { getMainClient } from "../supabase.js";
import {
  CreateFocusItemSchema,
  UpdateFocusItemSchema,
  DeleteFocusItemSchema,
  ChangeFocusStatusSchema,
} from "../schemas.js";
import { toCamelCase, toSnakeCase, AUTH_USER_ID } from "../utils.js";
import { registerDomain } from "../lib/actions.js";

/**
 * The to-do board. Listing is `framestudio_find type=focus`.
 *
 * focus_items is a personal board, read with the service key and scoped to the
 * owner by hand: its RLS is workspace-scoped, but the MCP is its owner's hands,
 * so a task created here belongs on the owner's board rather than the bot's.
 */
export function registerFocusTools(server: McpServer) {
  registerDomain(server, {
    name: "framestudio_focus",
    title: "To-do",
    description: `The personal to-do board (todo / in_progress / done). Ticking something done stamps completed_at, which the weekly completion chart reads. This is not the assignment surface - briefs handed to another person are framestudio_job.`,
    actions: {
      create: {
        summary: "Add a task to the board",
        schema: CreateFocusItemSchema,
        run: async (params) => {
          const p = params as z.infer<typeof CreateFocusItemSchema>;
          const db = getMainClient();
          const isDone = p.status === "done";
          const row = toSnakeCase({
            ...p,
            userId: AUTH_USER_ID,
            // workspace_id is NOT NULL DEFAULT current_workspace(), and that
            // function reads auth.uid() - which is NULL under the secret key, so
            // the default evaluates to NULL and the insert fails on the NOT NULL
            // constraint. Set it explicitly; the owner's workspace is their own id.
            workspaceId: AUTH_USER_ID,
            completed: isDone,
            completedAt: isDone ? new Date().toISOString() : null,
          });
          const { data, error } = await db.from("focus_items").insert(row).select().single();
          if (error) throw error;
          return {
            content: [{ type: "text", text: `Focus item created:\n${JSON.stringify(toCamelCase(data), null, 2)}` }],
          };
        },
      },

      update: {
        summary: "Change a task's text, project, priority or due date",
        schema: UpdateFocusItemSchema,
        run: async (params) => {
          const p = params as z.infer<typeof UpdateFocusItemSchema>;
          const db = getMainClient();
          const { id, ...rest } = p;
          if (Object.keys(rest).length === 0) throw new Error("Nothing to change: pass at least one field.");
          const update: Record<string, unknown> = toSnakeCase(rest);
          if (rest.status !== undefined) {
            const isDone = rest.status === "done";
            update.completed = isDone;
            update.completed_at = isDone ? new Date().toISOString() : null;
          }
          const { data, error } = await db.from("focus_items").update(update).eq("id", id).select().single();
          if (error) throw error;
          return {
            content: [{ type: "text", text: `Focus item updated:\n${JSON.stringify(toCamelCase(data), null, 2)}` }],
          };
        },
      },

      status: {
        summary: "Move a task between todo / in_progress / done",
        schema: ChangeFocusStatusSchema,
        run: async (params) => {
          const p = params as z.infer<typeof ChangeFocusStatusSchema>;
          const db = getMainClient();
          const isDone = p.status === "done";
          const { data, error } = await db
            .from("focus_items")
            .update({
              status: p.status,
              completed: isDone,
              completed_at: isDone ? new Date().toISOString() : null,
            })
            .eq("id", p.id)
            .select()
            .single();
          if (error) throw error;
          return {
            content: [
              { type: "text", text: `Status changed to ${p.status}:\n${JSON.stringify(toCamelCase(data), null, 2)}` },
            ],
          };
        },
      },

      delete: {
        summary: "Delete a task permanently",
        schema: DeleteFocusItemSchema,
        run: async (params) => {
          const p = params as z.infer<typeof DeleteFocusItemSchema>;
          const db = getMainClient();
          const { error } = await db.from("focus_items").delete().eq("id", p.id);
          if (error) throw error;
          return { content: [{ type: "text", text: `Focus item ${p.id} deleted.` }] };
        },
      },
    },
  });
}
