import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { z } from "zod";
import { getDb } from "../supabase.js";
import {
  CreateBlogSchema,
  UpdateBlogSchema,
  DeleteBlogSchema,
  CreatePortfolioSchema,
  UpdatePortfolioSchema,
  DeletePortfolioSchema,
} from "../schemas.js";
import { toCamelCase, toSnakeCase } from "../utils.js";
import { registerDomain } from "../lib/actions.js";

function slugify(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .slice(0, 120);
}

/**
 * What the studio publishes: blog posts and portfolio entries. Both live behind
 * `enforce_publish_cap()`, which reads `team_can()` from `auth.uid()` — so the
 * publish transition only works through the signed-in account, which is what
 * `getDb()` returns. Editing an already-live entry is not guarded.
 *
 * Reading is `framestudio_find type=blog|portfolio` and `framestudio_get`.
 */
export function registerContentTools(server: McpServer) {
  registerDomain(server, {
    name: "framestudio_content",
    title: "Blog & Portfolio",
    description: `The two things the studio publishes. A post or entry arrives unpublished unless you say otherwise; setting published: true is the transition the database re-checks against your blog:publish / portfolio:publish capability. Portfolio splits into two shelves by kind: "project" is a whole build, "design" is one section of a site.`,
    actions: {
      "blog.create": {
        summary: "Write a blog post (draft unless published is set)",
        schema: CreateBlogSchema,
        run: async (params) => {
          const p = params as z.infer<typeof CreateBlogSchema>;
          const db = await getDb();
          const slug = p.slug || slugify(p.title);
          const row = toSnakeCase({ ...p, slug });
          const { data, error } = await db.from("blogs").insert(row).select().single();
          if (error) throw error;
          return {
            content: [{ type: "text", text: `Blog created:\n${JSON.stringify(toCamelCase(data), null, 2)}` }],
          };
        },
      },

      "blog.update": {
        summary: "Edit a post; published:true publishes it (needs blog:publish)",
        schema: UpdateBlogSchema,
        run: async (params) => {
          const p = params as z.infer<typeof UpdateBlogSchema>;
          const db = await getDb();
          const { id, ...rest } = p;
          if (Object.keys(rest).length === 0) throw new Error("Nothing to change: pass at least one field.");
          const row = toSnakeCase({ ...rest, updatedAt: new Date().toISOString() });
          const { data, error } = await db.from("blogs").update(row).eq("id", id).select().single();
          if (error) throw error;
          return {
            content: [{ type: "text", text: `Blog updated:\n${JSON.stringify(toCamelCase(data), null, 2)}` }],
          };
        },
      },

      "blog.delete": {
        summary: "Delete a post permanently (no archive)",
        schema: DeleteBlogSchema,
        run: async (params) => {
          const p = params as z.infer<typeof DeleteBlogSchema>;
          const db = await getDb();
          const { error } = await db.from("blogs").delete().eq("id", p.id);
          if (error) throw error;
          return { content: [{ type: "text", text: `Blog ${p.id} deleted.` }] };
        },
      },

      "portfolio.create": {
        summary: "Add a project or a design section (draft unless published)",
        schema: CreatePortfolioSchema,
        run: async (params) => {
          const p = params as z.infer<typeof CreatePortfolioSchema>;
          const db = await getDb();
          const slug = p.slug || slugify(p.title);
          const row = toSnakeCase({ ...p, slug });
          const { data, error } = await db.from("portfolio_projects").insert(row).select().single();
          if (error) throw error;
          return {
            content: [
              { type: "text", text: `Portfolio project created:\n${JSON.stringify(toCamelCase(data), null, 2)}` },
            ],
          };
        },
      },

      "portfolio.update": {
        summary: "Edit an entry; published:true publishes it (needs portfolio:publish)",
        schema: UpdatePortfolioSchema,
        run: async (params) => {
          const p = params as z.infer<typeof UpdatePortfolioSchema>;
          const db = await getDb();
          const { id, ...rest } = p;
          if (Object.keys(rest).length === 0) throw new Error("Nothing to change: pass at least one field.");
          const row = toSnakeCase({ ...rest, updatedAt: new Date().toISOString() });
          const { data, error } = await db.from("portfolio_projects").update(row).eq("id", id).select().single();
          if (error) throw error;
          return {
            content: [{ type: "text", text: `Portfolio project updated:\n${JSON.stringify(toCamelCase(data), null, 2)}` }],
          };
        },
      },

      "portfolio.delete": {
        summary: "Delete an entry permanently",
        schema: DeletePortfolioSchema,
        run: async (params) => {
          const p = params as z.infer<typeof DeletePortfolioSchema>;
          const db = await getDb();
          const { error } = await db.from("portfolio_projects").delete().eq("id", p.id);
          if (error) throw error;
          return { content: [{ type: "text", text: `Portfolio project ${p.id} deleted.` }] };
        },
      },
    },
  });
}
