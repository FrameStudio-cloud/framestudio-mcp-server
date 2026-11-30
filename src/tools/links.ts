import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { z } from "zod";
import { getDb } from "../supabase.js";
import { CreateLinkSchema, UpdateLinkSchema, DeleteLinkSchema } from "../schemas.js";
import { toCamelCase, toSnakeCase } from "../utils.js";
import { registerDomain } from "../lib/actions.js";

/**
 * The Links Hub: client sites, product dashboards, internal tools. Reading is
 * `framestudio_find type=link`.
 */
export function registerLinkTools(server: McpServer) {
  registerDomain(server, {
    name: "framestudio_link",
    title: "Link",
    description: `The Links Hub - one row per client site, dashboard or internal tool, with category, live URL, repo and tags. Reading is framestudio_find type=link.`,
    actions: {
      create: {
        summary: "Add a link to the hub",
        schema: CreateLinkSchema,
        run: async (params) => {
          const p = params as z.infer<typeof CreateLinkSchema>;
          const db = await getDb();
          const row = toSnakeCase(p);
          const { data, error } = await db.from("links").insert(row).select().single();
          if (error) throw error;
          return {
            content: [{ type: "text", text: `Link created:\n${JSON.stringify(toCamelCase(data), null, 2)}` }],
          };
        },
      },

      update: {
        summary: "Edit a link; changing the URL moves it",
        schema: UpdateLinkSchema,
        run: async (params) => {
          const p = params as z.infer<typeof UpdateLinkSchema>;
          const db = await getDb();
          const { id, ...rest } = p;
          if (Object.keys(rest).length === 0) throw new Error("Nothing to change: pass at least one field.");
          const row = toSnakeCase(rest);
          const { data, error } = await db.from("links").update(row).eq("id", id).select().single();
          if (error) throw error;
          return {
            content: [{ type: "text", text: `Link updated:\n${JSON.stringify(toCamelCase(data), null, 2)}` }],
          };
        },
      },

      delete: {
        summary: "Delete a link permanently (no archive)",
        schema: DeleteLinkSchema,
        run: async (params) => {
          const p = params as z.infer<typeof DeleteLinkSchema>;
          const db = await getDb();
          const { error } = await db.from("links").delete().eq("id", p.id);
          if (error) throw error;
          return { content: [{ type: "text", text: `Link ${p.id} deleted.` }] };
        },
      },
    },
  });
}
