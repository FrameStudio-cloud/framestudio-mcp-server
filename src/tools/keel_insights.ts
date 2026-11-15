import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { getKeelClient, getKeelAdminToken } from "../supabase.js";
import {
  GetShopActivitySchema,
  ListChatConfigsSchema,
  PlatformFeeSummarySchema,
  PlatformUsageStatsSchema,
  ListFeedbackSchema,
  DismissalCountsSchema,
} from "../schemas.js";
import { toCamelCase, handleError } from "../utils.js";

export function registerKeelInsightTools(server: McpServer) {
  server.registerTool(
    "framestudio_get_shop_activity",
    {
      title: "Get Shop Activity",
      description:
        "Per-shop sales/expense activity powering the Keel Pulse has-data/empty filters. Omit shopId for all shops, keyed by shop ID.",
      inputSchema: GetShopActivitySchema.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (params) => {
      try {
        const db = getKeelClient();
        const token = getKeelAdminToken();
        const { data, error } = await db.rpc("admin_shop_activity_summary", { p_token: token });
        if (error) throw error;
        const rows = toCamelCase(data || []);
        if (params.shopId) {
          const match = rows.find((r: { shopId?: string }) => r.shopId === params.shopId);
          if (!match) throw new Error("No activity for shop");
          return { content: [{ type: "text", text: JSON.stringify(match, null, 2) }] };
        }
        const map: Record<string, unknown> = {};
        rows.forEach((r: { shopId?: string }) => { if (r.shopId) map[r.shopId] = r; });
        return { content: [{ type: "text", text: JSON.stringify(map, null, 2) }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_list_chat_configs",
    {
      title: "List Chat Configs",
      description:
        "AI-bot status per shop (pro-until date, plan tier) shown as badges on the Keel Pulse overview table.",
      inputSchema: ListChatConfigsSchema.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async () => {
      try {
        const db = getKeelClient();
        const token = getKeelAdminToken();
        const { data, error } = await db.rpc("admin_list_chat_configs", { p_token: token });
        if (error) throw error;
        const rows = (data || []).map((c: { shop_id: string; pro_until?: string; groq_api_key?: string; plan_tier?: string }) => ({
          shopId: c.shop_id,
          proUntil: c.pro_until ?? null,
          planTier: c.plan_tier || "free",
          hasGroqKey: !!c.groq_api_key,
        }));
        return { content: [{ type: "text", text: JSON.stringify(rows, null, 2) }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_platform_fee_summary",
    {
      title: "Platform Fee Summary",
      description:
        "1.5% platform-fee revenue powering the Platform fees block of Keel Pulse → Revenue: totals, per-day breakdown, recent fees.",
      inputSchema: PlatformFeeSummarySchema.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (params) => {
      try {
        const db = getKeelClient();
        const token = getKeelAdminToken();
        const { data, error } = await db.rpc("admin_platform_fee_summary", {
          p_token: token,
          p_days: params.days,
        });
        // An unauthorized token answers ok:false rather than erroring — same guard as the dashboard.
        if (error) throw error;
        if (!data?.ok) throw new Error("Fee summary unavailable (unauthorized or empty)");
        const summary = {
          count: data.count,
          totalKobo: data.total_kobo,
          last30dKobo: data.last_30d_kobo,
          byDay: (data.by_day || []).map((d: { date: string; total_kobo: number; count: number }) => ({
            date: d.date, totalKobo: d.total_kobo, count: d.count,
          })),
          recent: toCamelCase(data.recent || []),
        };
        return { content: [{ type: "text", text: JSON.stringify(summary, null, 2) }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_platform_usage_stats",
    {
      title: "Platform Usage Stats",
      description: "Platform-wide usage stats powering the Keel Pulse usage tab.",
      inputSchema: PlatformUsageStatsSchema.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async () => {
      try {
        const db = getKeelClient();
        const token = getKeelAdminToken();
        const { data, error } = await db.rpc("admin_platform_usage_stats", { p_token: token });
        if (error) throw error;
        return { content: [{ type: "text", text: JSON.stringify(toCamelCase(data), null, 2) }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_list_feedback",
    {
      title: "List Feedback",
      description:
        "Shop-owner feedback powering Keel Content → Docs feedback: {summary[], comments[]} across assistant + doc votes.",
      inputSchema: ListFeedbackSchema.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async () => {
      try {
        const db = getKeelClient();
        const token = getKeelAdminToken();
        const { data, error } = await db.rpc("admin_list_feedback", { p_token: token });
        if (error) throw error;
        const fb = {
          summary: toCamelCase(data?.summary || []),
          comments: toCamelCase(data?.comments || []),
        };
        return { content: [{ type: "text", text: JSON.stringify(fb, null, 2) }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_announcement_dismissal_counts",
    {
      title: "Announcement Dismissal Counts",
      description:
        "How many shop owners dismissed each announcement. Omit IDs to count all announcements.",
      inputSchema: DismissalCountsSchema.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (params) => {
      try {
        const db = getKeelClient();
        const token = getKeelAdminToken();
        let ids = params.announcementIds;
        if (!ids) {
          const { data: ann, error: annErr } = await db.from("announcements").select("id");
          if (annErr) throw annErr;
          ids = (ann || []).map((a: { id: string }) => a.id);
        }
        if (!ids.length) return { content: [{ type: "text", text: JSON.stringify({}, null, 2) }] };
        const { data, error } = await db.rpc("admin_announcement_dismissal_counts", {
          p_token: token,
          p_announcement_ids: ids,
        });
        if (error) throw error;
        const counts: Record<string, number> = {};
        (data || []).forEach((d: { announcement_id: string; dismissal_count: number }) => {
          counts[d.announcement_id] = Number(d.dismissal_count);
        });
        return { content: [{ type: "text", text: JSON.stringify(counts, null, 2) }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );
}
