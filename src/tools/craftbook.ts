import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { z } from "zod";
import { getMainClient } from "../supabase.js";
import { CreateCraftEntrySchema, UpdateCraftEntrySchema } from "../schemas.js";
import { toCamelCase, toSnakeCase, AUTH_USER_ID } from "../utils.js";
import { registerDomain } from "../lib/actions.js";

function deriveTitle(text: string): string | null {
  const first = (text || "").split("\n").map((l) => l.trim()).find((l) => l.length > 0) || "";
  const clean = first.replace(/^#+\s*/, "").slice(0, 120);
  return clean || null;
}

/**
 * The craftbook: a personal markdown notebook. Reading is
 * `framestudio_find type=craftbook` / `framestudio_get type=craftbook`.
 * Personal table, so the service key scoped to the owner by hand.
 */
export function registerCraftbookTools(server: McpServer) {
  registerDomain(server, {
    name: "framestudio_craftbook",
    title: "Craftbook Entry",
    description: `The personal business notebook - markdown entries about how the studio works. Title is derived from the first line when omitted, mirroring the dashboard autosave. Reading is framestudio_find type=craftbook.`,
    actions: {
      create: {
        summary: "Write an entry (title auto-derived from the first line)",
        schema: CreateCraftEntrySchema,
        run: async (params) => {
          const p = params as z.infer<typeof CreateCraftEntrySchema>;
          const db = getMainClient();
          const row = toSnakeCase({
            content: p.content,
            title: p.title ?? deriveTitle(p.content),
            tags: p.tags,
            category: p.category,
            pinned: p.pinned,
            userId: AUTH_USER_ID,
          });
          const { data, error } = await db.from("craftbook").insert(row).select().single();
          if (error) throw error;
          return {
            content: [{ type: "text", text: `Entry created:\n${JSON.stringify(toCamelCase(data), null, 2)}` }],
          };
        },
      },

      update: {
        summary: "Edit content, title, tags, category or pin",
        schema: UpdateCraftEntrySchema,
        run: async (params) => {
          const p = params as z.infer<typeof UpdateCraftEntrySchema>;
          const db = getMainClient();
          const { id, ...rest } = p;
          if (Object.keys(rest).length === 0) throw new Error("Nothing to change: pass at least one field.");
          const patch: Record<string, unknown> = { ...rest };
          if (patch.content !== undefined && patch.title === undefined) {
            patch.title = deriveTitle(patch.content as string);
          }
          const row = toSnakeCase({ ...patch, updatedAt: new Date().toISOString() });
          const { data, error } = await db.from("craftbook").update(row).eq("id", id).select().single();
          if (error) throw error;
          return {
            content: [{ type: "text", text: `Entry updated:\n${JSON.stringify(toCamelCase(data), null, 2)}` }],
          };
        },
      },
    },
  });
}
