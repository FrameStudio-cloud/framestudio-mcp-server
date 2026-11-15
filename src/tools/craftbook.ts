import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { getMainClient } from "../supabase.js";
import {
  ListCraftEntriesSchema,
  GetCraftEntrySchema,
  CreateCraftEntrySchema,
  UpdateCraftEntrySchema,
} from "../schemas.js";
import { toCamelCase, toSnakeCase, handleError, AUTH_USER_ID } from "../utils.js";

function deriveTitle(text: string): string | null {
  const first = (text || "").split("\n").map((l) => l.trim()).find((l) => l.length > 0) || "";
  const clean = first.replace(/^#+\s*/, "").slice(0, 120);
  return clean || null;
}

export function registerCraftbookTools(server: McpServer) {
  server.registerTool(
    "framestudio_list_craft_entries",
    {
      title: "List Craftbook Entries",
      description:
        "List personal business-notebook entries. Filters: search on title, tag, pinned.",
      inputSchema: ListCraftEntriesSchema.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        let query = db.from("craftbook").select("*").eq("user_id", AUTH_USER_ID);
        if (params.search) query = query.ilike("title", `%${params.search}%`);
        if (params.pinned !== undefined) query = query.eq("pinned", params.pinned);
        if (params.tag) query = query.contains("tags", [params.tag]);
        query = query.order("created_at", { ascending: false }).range(params.offset, params.offset + params.limit - 1);
        const { data, error } = await query;
        if (error) throw error;
        return { content: [{ type: "text", text: JSON.stringify(toCamelCase(data), null, 2) }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_get_craft_entry",
    {
      title: "Get Craftbook Entry",
      description: "Get a single notebook entry by ID with full markdown content.",
      inputSchema: GetCraftEntrySchema.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        const { data, error } = await db.from("craftbook").select("*").eq("id", params.id).single();
        if (error) throw error;
        return { content: [{ type: "text", text: JSON.stringify(toCamelCase(data), null, 2) }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_create_craft_entry",
    {
      title: "Create Craftbook Entry",
      description:
        "Write a notebook entry (markdown). Title auto-derived from the first line if omitted, mirroring the dashboard autosave.",
      inputSchema: CreateCraftEntrySchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        const row = toSnakeCase({
          content: params.content,
          title: params.title ?? deriveTitle(params.content),
          tags: params.tags,
          category: params.category,
          pinned: params.pinned,
          userId: AUTH_USER_ID,
        });
        const { data, error } = await db.from("craftbook").insert(row).select().single();
        if (error) throw error;
        return { content: [{ type: "text", text: `Entry created:\n${JSON.stringify(toCamelCase(data), null, 2)}` }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_update_craft_entry",
    {
      title: "Update Craftbook Entry",
      description:
        "Edit a notebook entry — content, title, tags, or pin/unpin via pinned. Only pass fields you want to change.",
      inputSchema: UpdateCraftEntrySchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        const { id, ...rest } = params;
        const patch: Record<string, unknown> = { ...rest };
        if (patch.content !== undefined && patch.title === undefined) {
          patch.title = deriveTitle(patch.content as string);
        }
        const row = toSnakeCase({ ...patch, updatedAt: new Date().toISOString() });
        const { data, error } = await db.from("craftbook").update(row).eq("id", id).select().single();
        if (error) throw error;
        return { content: [{ type: "text", text: `Entry updated:\n${JSON.stringify(toCamelCase(data), null, 2)}` }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );
}
