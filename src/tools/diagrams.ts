import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { z } from "zod";
import { getDb } from "../supabase.js";
import { UpsertDiagramSchema } from "../schemas.js";
import { toCamelCase } from "../utils.js";
import { registerDomain } from "../lib/actions.js";

type DiagramData = {
  tables?: unknown[];
  relationships?: unknown[];
  zoom?: number;
  projectRef?: string | null;
  notes?: string;
  tags?: string[];
  createdAt?: string | null;
  updatedAt?: string | null;
};

type DiagramRow = {
  id: string;
  diagramId: string;
  name: string;
  description?: string | null;
  diagramType?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  data?: DiagramData | null;
};

function toDiagram(row: Record<string, unknown>) {
  const c = toCamelCase(row) as DiagramRow;
  const data = c.data ?? {};
  return {
    id: c.diagramId,
    name: c.name,
    description: c.description ?? "",
    diagramType: c.diagramType ?? "architecture",
    projectRef: data.projectRef ?? null,
    notes: data.notes ?? "",
    tags: data.tags ?? [],
    zoom: data.zoom ?? 0.85,
    tables: data.tables ?? [],
    relationships: data.relationships ?? [],
    createdAt: data.createdAt ?? c.createdAt ?? null,
    updatedAt: data.updatedAt ?? c.updatedAt ?? null,
  };
}

/**
 * Architecture Studio documents: the system graph plus the Markdown that
 * explains it, stored in `schema_diagrams.data`. Reading is
 * `framestudio_find type=diagram` (metadata) or `framestudio_get type=diagram`
 * with the natural key or name (full document).
 *
 * Saving MERGES. The dashboard's editor writes the whole document on every
 * keystroke; an agent usually changes one part of it. Replacing `data` wholesale
 * from a call that only knew the graph would drop `notes` and `tags` — the half
 * of the document a diagram cannot regenerate.
 */
export function registerDiagramTools(server: McpServer) {
  registerDomain(server, {
    name: "framestudio_diagram",
    title: "Architecture Diagram",
    description: `Saved systems and database diagrams, keyed by a natural key like "framestudio-db". The document holds components (\`tables\`), connections (\`relationships\`), Markdown \`notes\` and \`tags\`. Saving is an upsert that merges: a field you omit keeps its stored value, so writing notes never erases the drawing and moving a node never erases the notes.`,
    actions: {
      save: {
        summary: "Create or update a diagram by its natural key",
        schema: UpsertDiagramSchema,
        run: async (params) => {
          const p = params as z.infer<typeof UpsertDiagramSchema>;
          const db = await getDb();
          const { data: row, error: findErr } = await db
            .from("schema_diagrams")
            .select("id, name, description, diagram_type, data, created_at, updated_at")
            .eq("diagram_id", p.diagramId)
            .maybeSingle();
          if (findErr) throw findErr;

          const existing = row ? (toCamelCase(row) as DiagramRow) : null;
          const previous = existing?.data ?? {};
          const now = new Date().toISOString();

          const data: DiagramData = {
            ...previous,
            tables: p.tables ?? previous.tables ?? [],
            relationships: p.relationships ?? previous.relationships ?? [],
            zoom: p.zoom ?? previous.zoom ?? 0.85,
            projectRef: p.projectRef !== undefined ? p.projectRef : previous.projectRef ?? null,
            notes: p.notes !== undefined ? p.notes : previous.notes ?? "",
            tags: p.tags !== undefined ? p.tags : previous.tags ?? [],
            // The dashboard sorts and labels by these; keep the first creation
            // time rather than resetting it on every save.
            createdAt: previous.createdAt ?? existing?.createdAt ?? now,
            updatedAt: now,
          };

          const record = {
            diagram_id: p.diagramId,
            name: p.name,
            description: p.description !== undefined ? p.description : existing?.description ?? "",
            diagram_type: p.diagramType ?? existing?.diagramType ?? "architecture",
            data,
          };

          const { data: saved, error } = existing
            ? await db
                .from("schema_diagrams")
                .update({ ...record, updated_at: now })
                .eq("id", existing.id)
                .select()
                .single()
            : await db.from("schema_diagrams").insert(record).select().single();
          if (error) throw error;

          return {
            content: [
              {
                type: "text",
                text: `Diagram ${existing ? "updated" : "created"}:\n${JSON.stringify(toDiagram(saved as Record<string, unknown>), null, 2)}`,
              },
            ],
          };
        },
      },
    },
  });
}
