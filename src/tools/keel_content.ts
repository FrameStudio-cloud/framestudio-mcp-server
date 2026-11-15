import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { getKeelClient, getKeelAdminToken } from "../supabase.js";
import {
  ListContentItemsSchema,
  CreateContentItemSchema,
  UpdateContentItemSchema,
} from "../schemas.js";
import { toCamelCase, handleError } from "../utils.js";

const STALE_AFTER_DAYS = 90;

/** Port of the dashboard's extractYouTubeId (src/lib/youtube.js): bare ID or pasted URL → 11-char ID or null. */
function extractYouTubeId(value: string): string | null {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  if (/^[A-Za-z0-9_-]{11}$/.test(raw)) return raw;
  try {
    const url = new URL(raw);
    const host = url.hostname.toLowerCase();
    if (host === "youtu.be" || host === "www.youtu.be") {
      const id = url.pathname.slice(1).split("/")[0];
      return /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
    }
    if (!/(^|\.)youtube(-nocookie)?\.com$/.test(host)) return null;
    const segments = url.pathname.split("/").filter(Boolean);
    if (segments.length && ["embed", "shorts", "live", "v"].includes(segments[0])) {
      return /^[A-Za-z0-9_-]{11}$/.test(segments[1]) ? segments[1] : null;
    }
    const v = url.searchParams.get("v");
    return v && /^[A-Za-z0-9_-]{11}$/.test(v) ? v : null;
  } catch {
    return null;
  }
}

export function registerKeelContentTools(server: McpServer) {
  server.registerTool(
    "framestudio_list_content_items",
    {
      title: "List Content Items",
      description:
        "List Keel help videos linked to docs. Filters: docSlug, published, staleOnly (unreviewed 90+ days, the dashboard's staleness rule).",
      inputSchema: ListContentItemsSchema.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (params) => {
      try {
        const db = getKeelClient();
        const token = getKeelAdminToken();
        const { data, error } = await db.rpc("admin_list_content_items", { p_token: token });
        if (error) throw error;
        let rows = toCamelCase(data || []);
        if (params.docSlug) rows = rows.filter((r: { docSlug?: string }) => r.docSlug === params.docSlug);
        if (params.published !== undefined) rows = rows.filter((r: { published?: boolean }) => !!r.published === params.published);
        if (params.staleOnly) {
          const cutoff = Date.now() - STALE_AFTER_DAYS * 86400000;
          rows = rows.filter((r: { lastReviewedAt?: string | null }) =>
            !r.lastReviewedAt || new Date(r.lastReviewedAt).getTime() < cutoff
          );
        }
        rows = rows.slice(0, params.limit);
        return { content: [{ type: "text", text: JSON.stringify(rows, null, 2) }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_create_content_item",
    {
      title: "Create Content Item",
      description:
        "Add a help video linked to a Keel doc. Accepts a bare video ID or any pasted YouTube URL (watch/shorts/embed/youtu.be). New rows are stamped reviewed on creation, mirroring the dashboard.",
      inputSchema: CreateContentItemSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async (params) => {
      try {
        const youtubeId = extractYouTubeId(params.youtubeUrl);
        if (!youtubeId) throw new Error("Could not read a YouTube video ID from youtubeUrl — paste a watch/shorts/embed/youtu.be URL or bare 11-char ID");
        const db = getKeelClient();
        const token = getKeelAdminToken();
        const { data, error } = await db.rpc("admin_upsert_content_item", {
          p_token: token,
          p_id: null,
          p_doc_slug: params.docSlug,
          p_youtube_id: youtubeId,
          p_title: params.title,
          p_description: params.description,
          p_sort_order: params.sortOrder,
          p_published: params.published,
          p_last_reviewed_at: new Date().toISOString(),
        });
        if (error) throw error;
        const record = toCamelCase(data?.[0] ?? null);
        return { content: [{ type: "text", text: `Content item created:\n${JSON.stringify(record, null, 2)}` }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_update_content_item",
    {
      title: "Update Content Item",
      description:
        "Edit a help video (re-link doc, swap video, publish/unpublish) or re-confirm a stale one via markReviewed. Only pass fields you want to change.",
      inputSchema: UpdateContentItemSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (params) => {
      try {
        const db = getKeelClient();
        const token = getKeelAdminToken();
        const { data: list, error: listErr } = await db.rpc("admin_list_content_items", { p_token: token });
        if (listErr) throw listErr;
        const items = toCamelCase(list || []);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const current = items.find((r: any) => r.id === params.id) as any;
        if (!current) throw new Error("Content item not found");
        let youtubeId = current.youtubeId ?? current.youtube_id;
        if (params.youtubeUrl !== undefined) {
          const parsed = extractYouTubeId(params.youtubeUrl);
          if (!parsed) throw new Error("Could not read a YouTube video ID from youtubeUrl");
          youtubeId = parsed;
        }
        const { data, error } = await db.rpc("admin_upsert_content_item", {
          p_token: token,
          p_id: params.id,
          p_doc_slug: params.docSlug ?? current.docSlug ?? current.doc_slug,
          p_youtube_id: youtubeId,
          p_title: params.title ?? current.title,
          p_description: params.description ?? current.description ?? "",
          p_sort_order: params.sortOrder ?? current.sortOrder ?? current.sort_order ?? 0,
          p_published: params.published ?? current.published ?? false,
          p_last_reviewed_at:
            params.markReviewed
              ? new Date().toISOString()
              : (current.lastReviewedAt ?? current.last_reviewed_at ?? null),
        });
        if (error) throw error;
        const record = toCamelCase(data?.[0] ?? null);
        return { content: [{ type: "text", text: `Content item updated:\n${JSON.stringify(record, null, 2)}` }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );
}
