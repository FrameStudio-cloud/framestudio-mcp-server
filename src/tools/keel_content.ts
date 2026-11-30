import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { z } from "zod";
import { getKeelClient, getKeelAdminToken } from "../supabase.js";
import {
  ListAnnouncementsSchema,
  CreateAnnouncementSchema,
  UpdateAnnouncementSchema,
  ListContentItemsSchema,
  CreateContentItemSchema,
  UpdateContentItemSchema,
  ListKeelDocsSchema,
  GetKeelDocSchema,
  CreateKeelDocSchema,
  UpdateKeelDocSchema,
} from "../schemas.js";
import { toCamelCase, toSnakeCase } from "../utils.js";
import { registerDomain } from "../lib/actions.js";

/**
 * What a shop reads and watches in Keel: announcements, help videos, and the
 * help-centre guides. Operator work - shops, money, feature flags - is
 * `framestudio_keel`, because it is a different job for a different audience.
 */

const STALE_AFTER_DAYS = 90;

function slugify(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, "")
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

/** Port of the dashboard's extractYouTubeId: bare ID or pasted URL -> 11-char ID. */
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
  registerDomain(server, {
    name: "framestudio_keel_content",
    title: "Keel content",
    description: `What shop owners read and watch: announcements (info/warning/alert/sale/maintenance, time-boxed), help videos attached to a doc, and the help-centre guides themselves. Videos accept a bare ID or any pasted YouTube URL, and the staleness rule is the dashboard's: unreviewed for 90 days.`,
    actions: {
      announcements: {
        summary: "List announcements (filter by variant, activeOnly)",
        schema: ListAnnouncementsSchema,
        run: async (params) => {
          const p = params as z.infer<typeof ListAnnouncementsSchema>;
          const db = getKeelClient();
          let query = db.from("announcements").select("*").order("created_at", { ascending: false }).limit(p.limit);
          if (p.variant) query = query.eq("variant", p.variant);
          const { data, error } = await query;
          if (error) throw error;
          let rows = toCamelCase(data || []);
          if (p.activeOnly) {
            const now = Date.now();
            rows = rows.filter((a: { startsAt?: string; expiresAt?: string | null }) => {
              const started = !a.startsAt || new Date(a.startsAt).getTime() <= now;
              const notExpired = !a.expiresAt || new Date(a.expiresAt).getTime() > now;
              return started && notExpired;
            });
          }
          return { content: [{ type: "text", text: JSON.stringify(rows, null, 2) }] };
        },
      },

      "announcement.create": {
        summary: "Create an announcement",
        schema: CreateAnnouncementSchema,
        run: async (params) => {
          const p = params as z.infer<typeof CreateAnnouncementSchema>;
          const payload = toSnakeCase({
            title: p.title,
            message: p.message ?? null,
            linkUrl: p.linkUrl ?? null,
            bgImageUrl: p.bgImageUrl ?? null,
            variant: p.variant,
            priority: p.priority,
            startsAt: p.startsAt ?? new Date().toISOString(),
            expiresAt: p.expiresAt ?? null,
            linkText: p.linkText,
          });
          const { data, error } = await getKeelClient().rpc("admin_upsert_announcement", {
            p_token: getKeelAdminToken(),
            p_id: null,
            p_data: payload,
          });
          if (error) throw error;
          return {
            content: [
              {
                type: "text",
                text: `Announcement created:\n${JSON.stringify(toCamelCase(data?.[0] ?? null), null, 2)}`,
              },
            ],
          };
        },
      },

      "announcement.update": {
        summary: "Edit an announcement; only pass what changes",
        schema: UpdateAnnouncementSchema,
        run: async (params) => {
          const p = params as z.infer<typeof UpdateAnnouncementSchema>;
          const { id, ...rest } = p;
          const { data, error } = await getKeelClient().rpc("admin_upsert_announcement", {
            p_token: getKeelAdminToken(),
            p_id: id,
            p_data: toSnakeCase(rest),
          });
          if (error) throw error;
          return {
            content: [
              {
                type: "text",
                text: `Announcement updated:\n${JSON.stringify(toCamelCase(data?.[0] ?? null), null, 2)}`,
              },
            ],
          };
        },
      },

      videos: {
        summary: "Help videos linked to docs (staleOnly = unreviewed 90+ days)",
        schema: ListContentItemsSchema,
        run: async (params) => {
          const p = params as z.infer<typeof ListContentItemsSchema>;
          const { data, error } = await getKeelClient().rpc("admin_list_content_items", {
            p_token: getKeelAdminToken(),
          });
          if (error) throw error;
          let rows = toCamelCase(data || []);
          if (p.docSlug) rows = rows.filter((r: { docSlug?: string }) => r.docSlug === p.docSlug);
          if (p.published !== undefined) {
            rows = rows.filter((r: { published?: boolean }) => !!r.published === p.published);
          }
          if (p.staleOnly) {
            const cutoff = Date.now() - STALE_AFTER_DAYS * 86400000;
            rows = rows.filter(
              (r: { lastReviewedAt?: string | null }) =>
                !r.lastReviewedAt || new Date(r.lastReviewedAt).getTime() < cutoff
            );
          }
          return { content: [{ type: "text", text: JSON.stringify(rows.slice(0, p.limit), null, 2) }] };
        },
      },

      "video.create": {
        summary: "Attach a help video to a doc (bare ID or any YouTube URL)",
        schema: CreateContentItemSchema,
        run: async (params) => {
          const p = params as z.infer<typeof CreateContentItemSchema>;
          const youtubeId = extractYouTubeId(p.youtubeUrl);
          if (!youtubeId) {
            throw new Error(
              "Could not read a YouTube video ID from youtubeUrl - paste a watch/shorts/embed/youtu.be URL or an 11-char ID"
            );
          }
          const { data, error } = await getKeelClient().rpc("admin_upsert_content_item", {
            p_token: getKeelAdminToken(),
            p_id: null,
            p_doc_slug: p.docSlug,
            p_youtube_id: youtubeId,
            p_title: p.title,
            p_description: p.description,
            p_sort_order: p.sortOrder,
            p_published: p.published,
            p_last_reviewed_at: new Date().toISOString(),
          });
          if (error) throw error;
          return {
            content: [
              {
                type: "text",
                text: `Content item created:\n${JSON.stringify(toCamelCase(data?.[0] ?? null), null, 2)}`,
              },
            ],
          };
        },
      },

      "video.update": {
        summary: "Edit or re-link a video, or re-confirm it with markReviewed",
        schema: UpdateContentItemSchema,
        run: async (params) => {
          const p = params as z.infer<typeof UpdateContentItemSchema>;
          const db = getKeelClient();
          const token = getKeelAdminToken();
          const { data: list, error: listErr } = await db.rpc("admin_list_content_items", { p_token: token });
          if (listErr) throw listErr;
          const items = toCamelCase(list || []);
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const current = items.find((r: any) => r.id === p.id) as any;
          if (!current) throw new Error("Content item not found");

          let youtubeId = current.youtubeId ?? current.youtube_id;
          if (p.youtubeUrl !== undefined) {
            const parsed = extractYouTubeId(p.youtubeUrl);
            if (!parsed) throw new Error("Could not read a YouTube video ID from youtubeUrl");
            youtubeId = parsed;
          }

          const { data, error } = await db.rpc("admin_upsert_content_item", {
            p_token: token,
            p_id: p.id,
            p_doc_slug: p.docSlug ?? current.docSlug ?? current.doc_slug,
            p_youtube_id: youtubeId,
            p_title: p.title ?? current.title,
            p_description: p.description ?? current.description ?? "",
            p_sort_order: p.sortOrder ?? current.sortOrder ?? current.sort_order ?? 0,
            p_published: p.published ?? current.published ?? false,
            p_last_reviewed_at: p.markReviewed
              ? new Date().toISOString()
              : (current.lastReviewedAt ?? current.last_reviewed_at ?? null),
          });
          if (error) throw error;
          return {
            content: [
              {
                type: "text",
                text: `Content item updated:\n${JSON.stringify(toCamelCase(data?.[0] ?? null), null, 2)}`,
              },
            ],
          };
        },
      },

      docs: {
        summary: "Help-centre guides (category, mode, published, search)",
        schema: ListKeelDocsSchema,
        run: async (params) => {
          const p = params as z.infer<typeof ListKeelDocsSchema>;
          const { data, error } = await getKeelClient().rpc("admin_list_keel_docs", {
            p_token: getKeelAdminToken(),
          });
          if (error) throw error;
          let docs = toCamelCase(data || []);
          if (p.category) docs = docs.filter((d: { category?: string }) => d.category === p.category);
          if (p.mode) docs = docs.filter((d: { mode?: string }) => d.mode === p.mode);
          if (p.published !== undefined) {
            docs = docs.filter((d: { published?: boolean }) => !!d.published === p.published);
          }
          if (p.search) {
            const q = p.search.toLowerCase();
            docs = docs.filter((d: { title?: string; summary?: string; category?: string }) =>
              `${d.title || ""} ${d.summary || ""} ${d.category || ""}`.toLowerCase().includes(q)
            );
          }
          return { content: [{ type: "text", text: JSON.stringify(docs.slice(0, p.limit), null, 2) }] };
        },
      },

      doc: {
        summary: "One guide by id or slug",
        schema: GetKeelDocSchema,
        run: async (params) => {
          const p = params as z.infer<typeof GetKeelDocSchema>;
          if (!p.id && !p.slug) throw new Error("Provide id or slug");
          const { data, error } = await getKeelClient().rpc("admin_list_keel_docs", {
            p_token: getKeelAdminToken(),
          });
          if (error) throw error;
          const docs = toCamelCase(data || []);
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const match = docs.find((d: any) => (p.id && d.id === p.id) || (p.slug && d.slug === p.slug));
          if (!match) throw new Error(`No Keel doc matches ${p.id ?? p.slug}.`);
          return { content: [{ type: "text", text: JSON.stringify(match, null, 2) }] };
        },
      },

      "doc.create": {
        summary: "Write a guide (content is sections: heading/paragraphs/steps)",
        schema: CreateKeelDocSchema,
        run: async (params) => {
          const p = params as z.infer<typeof CreateKeelDocSchema>;
          const { data, error } = await getKeelClient().rpc("admin_upsert_keel_doc", {
            p_token: getKeelAdminToken(),
            p_id: null,
            p_slug: p.slug || slugify(p.title),
            p_title: p.title,
            p_category: p.category,
            p_summary: p.summary,
            p_mode: p.mode,
            p_published: p.published,
            p_content: p.content,
            p_related: p.related,
          });
          if (error) throw error;
          return {
            content: [
              { type: "text", text: `Keel doc created:\n${JSON.stringify(toCamelCase(data?.[0] ?? null), null, 2)}` },
            ],
          };
        },
      },

      "doc.update": {
        summary: "Edit a guide; content replaces the sections",
        schema: UpdateKeelDocSchema,
        run: async (params) => {
          const p = params as z.infer<typeof UpdateKeelDocSchema>;
          const db = getKeelClient();
          const token = getKeelAdminToken();
          // The RPC takes the full row shape, so merge onto the current one.
          const { data: list, error: listErr } = await db.rpc("admin_list_keel_docs", { p_token: token });
          if (listErr) throw listErr;
          const docs = toCamelCase(list || []);
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const current = docs.find((d: any) => d.id === p.id);
          if (!current) throw new Error("Keel doc not found");
          const merged = { ...current, ...p };

          const { data, error } = await db.rpc("admin_upsert_keel_doc", {
            p_token: token,
            p_id: p.id,
            p_slug: merged.slug,
            p_title: merged.title,
            p_category: merged.category || "Getting started",
            p_summary: merged.summary || "",
            p_mode: merged.mode || "both",
            p_published: !!merged.published,
            p_content: merged.content || [],
            p_related: merged.related || [],
          });
          if (error) throw error;
          return {
            content: [
              { type: "text", text: `Keel doc updated:\n${JSON.stringify(toCamelCase(data?.[0] ?? null), null, 2)}` },
            ],
          };
        },
      },
    },
  });
}
