import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { z } from "zod";
import { getDb } from "../supabase.js";
import { UpsertDiagramSchema } from "../schemas.js";
import { toCamelCase } from "../utils.js";
import { registerDomain } from "../lib/actions.js";

function toDiagram(row: Record<string, unknown>) {
  const c = toCamelCase(row) as {
    diagramId: string;
    name: string;
    description: string;
    diagramType: string;
    data?: { tables?: unknown[]; relationships?: unknown[]; zoom?: number; projectRef?: string | null };
  };
  return {
    id: c.diagramId,
    name: c.name,
    description: c.description,
    diagramType: c.diagramType,
    projectRef: c.data?.projectRef ?? null,
    zoom: c.data?.zoom ?? 0.75,
    tables: c.data?.tables ?? [],
    relationships: c.data?.relationships ?? [],
  };
}

/**
 * Schema diagrams: the flow editor's saved graphs. Reading is
 * `framestudio_find type=diagram` (metadata) or `framestudio_get type=diagram`
 * with the natural key or name (full tables + relationships).
 */
export function registerDiagramTools(server: McpServer) {
  registerDomain(server, {
    name: "framestudio_diagram",
    title: "Schema Diagram",
    description: `Saved database / flow diagrams, keyed by a natural key like "framestudio-db". Saving is an upsert: the same key overwrites in place, the way the dashboard's editor does.`,
    actions: {
      save: {
        summary: "Create or overwrite a diagram by its natural key",
        schema: UpsertDiagramSchema,
        run: async (params) => {
          const p = params as z.infer<typeof UpsertDiagramSchema>;
          const db = await getDb();
          const record = {
            diagram_id: p.diagramId,
            name: p.name,
            description: p.description,
            diagram_type: p.diagramType,
            data: {
              tables: p.tables,
              relationships: p.relationships,
              zoom: p.zoom,
              projectRef: p.projectRef ?? null,
            },
          };
          const { data: existing, error: findErr } = await db
            .from("schema_diagrams")
            .select("id")
            .eq("diagram_id", p.diagramId)
            .maybeSingle();
          if (findErr) throw findErr;

          const { data, error } = existing
            ? await db
                .from("schema_diagrams")
                .update({ ...record, updated_at: new Date().toISOString() })
                .eq("id", (existing as { id: string }).id)
                .select()
                .single()
            : await db.from("schema_diagrams").insert(record).select().single();
          if (error) throw error;

          return {
            content: [
              {
                type: "text",
                text: `Diagram ${existing ? "updated" : "created"}:\n${JSON.stringify(toDiagram(data as Record<string, unknown>), null, 2)}`,
              },
            ],
          };
        },
      },
    },
  });
}
