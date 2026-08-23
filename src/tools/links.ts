import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { getMainClient } from "../supabase.js";
import {
  ListLinksSchema,
  CreateLinkSchema,
  UpdateLinkSchema,
  DeleteLinkSchema,
} from "../schemas.js";
import { toCamelCase, toSnakeCase, handleError, AUTH_USER_ID } from "../utils.js";

export function registerLinkTools(server: McpServer) {
  server.registerTool(
    "framestudio_list_links",
    {
      title: "List Links",
      description: `List categorized links. Filter by category (client-sites/products/internal), favourite status, or search.`,
      inputSchema: ListLinksSchema.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        let query = db.from("links").select("*").eq("user_id", AUTH_USER_ID);
        if (params.category) query = query.eq("category", params.category);
        if (params.favourite !== undefined) query = query.eq("favourite", params.favourite);
        if (params.search) {
          query = query.or(`client_name.ilike.%${params.search}%,tags::text.ilike.%${params.search}%`);
        }
        query = query.order("created_at", { ascending: false }).range(params.offset, params.offset + params.limit - 1);
        const { data, error } = await query;
        if (error) throw error;
        return { content: [{ type: "text", text: JSON.stringify(toCamelCase(data), null, 2) }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_create_link",
    {
      title: "Create Link",
      description: "Add a new link to the hub.",
      inputSchema: CreateLinkSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        const row = toSnakeCase({ ...params, userId: AUTH_USER_ID });
        const { data, error } = await db.from("links").insert(row).select().single();
        if (error) throw error;
        return { content: [{ type: "text", text: `Link created:\n${JSON.stringify(toCamelCase(data), null, 2)}` }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_update_link",
    {
      title: "Update Link",
      description: "Update an existing link.",
      inputSchema: UpdateLinkSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        const { id, ...rest } = params;
        const row = toSnakeCase(rest);
        const { data, error } = await db.from("links").update(row).eq("id", id).select().single();
        if (error) throw error;
        return { content: [{ type: "text", text: `Link updated:\n${JSON.stringify(toCamelCase(data), null, 2)}` }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_delete_link",
    {
      title: "Delete Link",
      description: "Delete a link.",
      inputSchema: DeleteLinkSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        const { error } = await db.from("links").delete().eq("id", params.id);
        if (error) throw error;
        return { content: [{ type: "text", text: `Link ${params.id} deleted.` }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );
}
