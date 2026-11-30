import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { z } from "zod";
import { getMainClient } from "../supabase.js";
import {
  MarkNotificationReadSchema,
  MarkAllNotificationsReadSchema,
  CreateNotificationSchema,
} from "../schemas.js";
import { toCamelCase, AUTH_USER_ID } from "../utils.js";
import { registerDomain } from "../lib/actions.js";

/**
 * The bell. Reading is `framestudio_find type=notification` (or `unread: true`).
 *
 * notifications is a personal table (`auth.uid() = user_id`), so the MCP writes
 * into the owner's bell rather than its own.
 */
export function registerNotificationTools(server: McpServer) {
  registerDomain(server, {
    name: "framestudio_notification",
    title: "Notification",
    description: `The bell feed. A notification is a url plus a sentence; dedupe_key keeps the same condition from re-alerting, and dismissing an entry is what marks it read. Reading is framestudio_find type=notification.`,
    actions: {
      read: {
        summary: "Mark one notification as read",
        schema: MarkNotificationReadSchema,
        run: async (params) => {
          const p = params as z.infer<typeof MarkNotificationReadSchema>;
          const db = getMainClient();
          const { error } = await db
            .from("notifications")
            .update({ read: true })
            .eq("id", p.id)
            .eq("user_id", AUTH_USER_ID);
          if (error) throw error;
          return { content: [{ type: "text", text: `Notification ${p.id} marked as read.` }] };
        },
      },

      readAll: {
        summary: "Mark every unread notification as read",
        schema: MarkAllNotificationsReadSchema,
        run: async () => {
          const db = getMainClient();
          const { error } = await db
            .from("notifications")
            .update({ read: true })
            .eq("user_id", AUTH_USER_ID)
            .eq("read", false);
          if (error) throw error;
          return { content: [{ type: "text", text: "All notifications marked as read." }] };
        },
      },

      create: {
        summary: "Push a notification into the bell",
        schema: CreateNotificationSchema,
        run: async (params) => {
          const p = params as z.infer<typeof CreateNotificationSchema>;
          const db = getMainClient();
          const { data, error } = await db
            .from("notifications")
            .insert({ user_id: AUTH_USER_ID, type: p.type, message: p.message, link: p.link })
            .select()
            .single();
          if (error) throw error;
          return {
            content: [
              { type: "text", text: `Notification created:\n${JSON.stringify(toCamelCase(data), null, 2)}` },
            ],
          };
        },
      },
    },
  });
}
