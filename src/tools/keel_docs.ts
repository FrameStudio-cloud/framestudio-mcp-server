import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { getKeelClient, getKeelAdminToken } from "../supabase.js";
import {
  ListKeelDocsSchema,
  GetKeelDocSchema,
  CreateKeelDocSchema,
  UpdateKeelDocSchema,
} from "../schemas.js";
import { toCamelCase, handleError } from "../utils.js";

function slugify(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, "")
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

export function registerKeelDocTools(server: McpServer) {
  server.registerTool(
    "framestudio_list_keel_docs",
    {
      title: "List Keel Docs",
      description:
        "List Keel help-center guides. Filters: category, mode (both/product/service), published, search on title/summary/category.",
      inputSchema: ListKeelDocsSchema.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (params) => {
      try {
        const db = getKeelClient();
        const token = getKeelAdminToken();
        const { data, error } = await db.rpc("admin_list_keel_docs", { p_token: token });
        if (error) throw error;
        let docs = toCamelCase(data || []);
        if (params.category) docs = docs.filter((d: { category?: string }) => d.category === params.category);
        if (params.mode) docs = docs.filter((d: { mode?: string }) => d.mode === params.mode);
        if (params.published !== undefined) docs = docs.filter((d: { published?: boolean }) => !!d.published === params.published);
        if (params.search) {
          const q = params.search.toLowerCase();
          docs = docs.filter((d: { title?: string; summary?: string; category?: string }) =>
            `${d.title || ""} ${d.summary || ""} ${d.category || ""}`.toLowerCase().includes(q)
          );
        }
        docs = docs.slice(0, params.limit);
        return { content: [{ type: "text", text: JSON.stringify(docs, null, 2) }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_get_keel_doc",
    {
      title: "Get Keel Doc",
      description: "Get a single Keel help-center guide by ID or slug.",
      inputSchema: GetKeelDocSchema.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (params) => {
      try {
        if (!params.id && !params.slug) throw new Error("Provide id or slug");
        const db = getKeelClient();
        const token = getKeelAdminToken();
        const { data, error } = await db.rpc("admin_list_keel_docs", { p_token: token });
        if (error) throw error;
        const docs = toCamelCase(data || []);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const match = docs.find((d: any) =>
          (params.id && d.id === params.id) || (params.slug && d.slug === params.slug)
        );
        if (!match) throw new Error("Keel doc not found");
        return { content: [{ type: "text", text: JSON.stringify(match, null, 2) }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_create_keel_doc",
    {
      title: "Create Keel Doc",
      description:
        "Create a Keel help-center guide. Content is sections: [{ heading?, paragraphs[]?, steps[]? }]. Slug auto-generated from title if omitted.",
      inputSchema: CreateKeelDocSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async (params) => {
      try {
        const db = getKeelClient();
        const token = getKeelAdminToken();
        const { data, error } = await db.rpc("admin_upsert_keel_doc", {
          p_token: token,
          p_id: null,
          p_slug: params.slug || slugify(params.title),
          p_title: params.title,
          p_category: params.category,
          p_summary: params.summary,
          p_mode: params.mode,
          p_published: params.published,
          p_content: params.content,
          p_related: params.related,
        });
        if (error) throw error;
        const record = toCamelCase(data?.[0] ?? null);
        return { content: [{ type: "text", text: `Keel doc created:\n${JSON.stringify(record, null, 2)}` }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_update_keel_doc",
    {
      title: "Update Keel Doc",
      description: "Update a Keel help-center guide. Only pass fields you want to change (content replaces sections).",
      inputSchema: UpdateKeelDocSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (params) => {
      try {
        const db = getKeelClient();
        const token = getKeelAdminToken();
        // Fetch current to preserve unspecified fields (RPC takes full row shape)
        const { data: list, error: listErr } = await db.rpc("admin_list_keel_docs", { p_token: token });
        if (listErr) throw listErr;
        const docs = toCamelCase(list || []);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const current = docs.find((d: any) => d.id === params.id);
        if (!current) throw new Error("Keel doc not found");
        const merged = { ...current, ...params };
        const { data, error } = await db.rpc("admin_upsert_keel_doc", {
          p_token: token,
          p_id: params.id,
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
        const record = toCamelCase(data?.[0] ?? null);
        return { content: [{ type: "text", text: `Keel doc updated:\n${JSON.stringify(record, null, 2)}` }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );
}
