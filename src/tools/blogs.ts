import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { getDb } from "../supabase.js";
import {
  ListBlogsSchema,
  GetBlogSchema,
  CreateBlogSchema,
  UpdateBlogSchema,
  DeleteBlogSchema,
} from "../schemas.js";
import { toCamelCase, toSnakeCase, handleError } from "../utils.js";

function slugify(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, "")
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

export function registerBlogTools(server: McpServer) {
  server.registerTool(
    "framestudio_list_blogs",
    {
      title: "List Blogs",
      description: `List blog posts. Filter by site (framestudio/keel), published status, or search title/excerpt.`,
      inputSchema: ListBlogsSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = await getDb();
        let query = db.from("blogs").select("*");
        if (params.site) query = query.eq("site", params.site);
        if (params.published !== undefined) query = query.eq("published", params.published);
        if (params.search) query = query.or(`title.ilike.%${params.search}%,excerpt.ilike.%${params.search}%`);
        query = query.order("created_at", { ascending: false }).range(params.offset, params.offset + params.limit - 1);
        const { data, error } = await query;
        if (error) throw error;
        return { content: [{ type: "text", text: JSON.stringify(toCamelCase(data), null, 2) }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_get_blog",
    {
      title: "Get Blog",
      description: "One blog post in full: content blocks, slug, site, tags and publish state. Accepts a uuid.",
      inputSchema: GetBlogSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = await getDb();
        const { data, error } = await db.from("blogs").select("*").eq("id", params.id).single();
        if (error) throw error;
        return { content: [{ type: "text", text: JSON.stringify(toCamelCase(data), null, 2) }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_create_blog",
    {
      title: "Create Blog",
      description: "Create a blog post. It arrives as a draft (published: false) unless you say otherwise; publishing needs blog:publish.",
      inputSchema: CreateBlogSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (params) => {
      try {
        // `enforce_publish_cap()` reads team_can(), which is {} without a JWT, so
        // a publish has to run as a real person. Writing a draft does not.
        const db = await getDb();
        const slug = params.slug || slugify(params.title);
        const row = toSnakeCase({ ...params, slug });
        const { data, error } = await db.from("blogs").insert(row).select().single();
        if (error) throw error;
        return { content: [{ type: "text", text: `Blog created:\n${JSON.stringify(toCamelCase(data), null, 2)}` }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_update_blog",
    {
      title: "Update Blog",
      description: "Edit a blog post. Only pass what changes. Setting published: true publishes it, which needs blog:publish.",
      inputSchema: UpdateBlogSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        // Only the false -> true transition is guarded; editing a post that is
        // already live does not need an identity.
        const { id, ...rest } = params;
        const db = await getDb();
        const row = toSnakeCase({ ...rest, updatedAt: new Date().toISOString() });
        const { data, error } = await db.from("blogs").update(row).eq("id", id).select().single();
        if (error) throw error;
        return { content: [{ type: "text", text: `Blog updated:\n${JSON.stringify(toCamelCase(data), null, 2)}` }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_delete_blog",
    {
      title: "Delete Blog",
      description: "Permanently delete a blog post. There is no archive, so this is not reversible.",
      inputSchema: DeleteBlogSchema,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = await getDb();
        const { error } = await db.from("blogs").delete().eq("id", params.id);
        if (error) throw error;
        return { content: [{ type: "text", text: `Blog ${params.id} deleted.` }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );
}
