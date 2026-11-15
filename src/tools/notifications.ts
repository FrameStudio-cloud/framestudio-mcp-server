import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { getMainClient } from "../supabase.js";
import {
  ListNotificationsSchema,
  MarkNotificationReadSchema,
  MarkAllNotificationsReadSchema,
  CreateNotificationSchema,
} from "../schemas.js";
import { toCamelCase, handleError, AUTH_USER_ID } from "../utils.js";

export function registerNotificationTools(server: McpServer) {
  server.registerTool(
    "framestudio_list_notifications",
    {
      title: "List Notifications",
      description: "List notifications. Filter to unread only.",
      inputSchema: ListNotificationsSchema.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        let query = db.from("notifications").select("*").eq("user_id", AUTH_USER_ID);
        if (params.unreadOnly) query = query.eq("read", false);
        query = query.order("created_at", { ascending: false }).limit(params.limit);
        const { data, error } = await query;
        if (error) throw error;
        return { content: [{ type: "text", text: JSON.stringify(toCamelCase(data), null, 2) }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_mark_notification_read",
    {
      title: "Mark Notification Read",
      description: "Mark a single notification as read.",
      inputSchema: MarkNotificationReadSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        const { error } = await db
          .from("notifications")
          .update({ read: true })
          .eq("id", params.id);
        if (error) throw error;
        return { content: [{ type: "text", text: `Notification ${params.id} marked as read.` }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_mark_all_notifications_read",
    {
      title: "Mark All Notifications Read",
      description: "Mark every unread notification as read.",
      inputSchema: MarkAllNotificationsReadSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      try {
        const db = getMainClient();
        const { error } = await db
          .from("notifications")
          .update({ read: true })
          .eq("user_id", AUTH_USER_ID)
          .eq("read", false);
        if (error) throw error;
        return { content: [{ type: "text", text: "All notifications marked as read." }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_create_notification",
    {
      title: "Create Notification",
      description: "Push a notification into the bell feed (type, message, link).",
      inputSchema: CreateNotificationSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        const { data, error } = await db
          .from("notifications")
          .insert({ user_id: AUTH_USER_ID, type: params.type, message: params.message, link: params.link })
          .select()
          .single();
        if (error) throw error;
        return { content: [{ type: "text", text: `Notification created:\n${JSON.stringify(toCamelCase(data), null, 2)}` }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );
}
