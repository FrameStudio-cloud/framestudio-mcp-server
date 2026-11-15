import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { getKeelClient, getKeelAdminToken } from "../supabase.js";
import {
  ListAnnouncementsSchema,
  CreateAnnouncementSchema,
  UpdateAnnouncementSchema,
} from "../schemas.js";
import { toCamelCase, toSnakeCase, handleError } from "../utils.js";

export function registerAnnouncementTools(server: McpServer) {
  server.registerTool(
    "framestudio_list_announcements",
    {
      title: "List Announcements",
      description:
        "List Keel POS announcements. Filters: variant (info/warning/alert/sale/maintenance), activeOnly (started, not expired).",
      inputSchema: ListAnnouncementsSchema.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (params) => {
      try {
        const db = getKeelClient();
        let query = db.from("announcements").select("*").order("created_at", { ascending: false }).limit(params.limit);
        if (params.variant) query = query.eq("variant", params.variant);
        const { data, error } = await query;
        if (error) throw error;
        let rows = toCamelCase(data || []);
        if (params.activeOnly) {
          const now = Date.now();
          rows = rows.filter((a: { startsAt?: string; expiresAt?: string | null }) => {
            const started = !a.startsAt || new Date(a.startsAt).getTime() <= now;
            const notExpired = !a.expiresAt || new Date(a.expiresAt).getTime() > now;
            return started && notExpired;
          });
        }
        return { content: [{ type: "text", text: JSON.stringify(rows, null, 2) }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_create_announcement",
    {
      title: "Create Announcement",
      description:
        "Create a Keel POS announcement (variant info/warning/alert/sale/maintenance, scheduling, link).",
      inputSchema: CreateAnnouncementSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async (params) => {
      try {
        const db = getKeelClient();
        const token = getKeelAdminToken();
        const payload = toSnakeCase({
          title: params.title,
          message: params.message ?? null,
          linkUrl: params.linkUrl ?? null,
          bgImageUrl: params.bgImageUrl ?? null,
          variant: params.variant,
          priority: params.priority,
          startsAt: params.startsAt ?? new Date().toISOString(),
          expiresAt: params.expiresAt ?? null,
          linkText: params.linkText,
        });
        const { data: rows, error } = await db.rpc("admin_upsert_announcement", {
          p_token: token,
          p_id: null,
          p_data: payload,
        });
        if (error) throw error;
        const record = toCamelCase(rows?.[0] ?? null);
        return { content: [{ type: "text", text: `Announcement created:\n${JSON.stringify(record, null, 2)}` }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_update_announcement",
    {
      title: "Update Announcement",
      description: "Update a Keel POS announcement. Only pass fields you want to change.",
      inputSchema: UpdateAnnouncementSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (params) => {
      try {
        const db = getKeelClient();
        const token = getKeelAdminToken();
        const { id, ...rest } = params;
        const { data: rows, error } = await db.rpc("admin_upsert_announcement", {
          p_token: token,
          p_id: id,
          p_data: toSnakeCase(rest),
        });
        if (error) throw error;
        const record = toCamelCase(rows?.[0] ?? null);
        return { content: [{ type: "text", text: `Announcement updated:\n${JSON.stringify(record, null, 2)}` }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );
}
