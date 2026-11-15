import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { getMainClient } from "../supabase.js";
import {
  ListDiagramsSchema,
  GetDiagramSchema,
  UpsertDiagramSchema,
} from "../schemas.js";
import { toCamelCase, handleError, AUTH_USER_ID } from "../utils.js";

function toDiagram(row: Record<string, unknown>) {
  const c = toCamelCase(row) as {
    diagramId: string; name: string; description: string; diagramType: string;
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

export function registerDiagramTools(server: McpServer) {
  server.registerTool(
    "framestudio_list_schema_diagrams",
    {
      title: "List Schema Diagrams",
      description: "List saved database/flow diagrams (metadata + structure). Filter by diagram type.",
      inputSchema: ListDiagramsSchema.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        let query = db.from("schema_diagrams").select("*").eq("user_id", AUTH_USER_ID);
        if (params.diagramType) query = query.eq("diagram_type", params.diagramType);
        query = query.order("updated_at", { ascending: false }).range(params.offset, params.offset + params.limit - 1);
        const { data, error } = await query;
        if (error) throw error;
        return { content: [{ type: "text", text: JSON.stringify((data || []).map(toDiagram), null, 2) }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_get_schema_diagram",
    {
      title: "Get Schema Diagram",
      description: "Get a single diagram by its natural key (diagramId, e.g. framestudio-db) with full tables + relationships.",
      inputSchema: GetDiagramSchema.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        const { data, error } = await db
          .from("schema_diagrams")
          .select("*")
          .eq("user_id", AUTH_USER_ID)
          .eq("diagram_id", params.diagramId)
          .single();
        if (error) throw error;
        return { content: [{ type: "text", text: JSON.stringify(toDiagram(data), null, 2) }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_upsert_schema_diagram",
    {
      title: "Upsert Schema Diagram",
      description:
        "Create or overwrite a diagram by its natural key (diagramId). Mirrors the dashboard's upsertDiagram — updates the existing row if the diagramId is already saved.",
      inputSchema: UpsertDiagramSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        const record = {
          user_id: AUTH_USER_ID,
          diagram_id: params.diagramId,
          name: params.name,
          description: params.description,
          diagram_type: params.diagramType,
          data: {
            tables: params.tables,
            relationships: params.relationships,
            zoom: params.zoom,
            projectRef: params.projectRef ?? null,
          },
        };
        const { data: existing, error: findErr } = await db
          .from("schema_diagrams")
          .select("id")
          .eq("user_id", AUTH_USER_ID)
          .eq("diagram_id", params.diagramId)
          .maybeSingle();
        if (findErr) throw findErr;
        let saved: unknown;
        if (existing) {
          const { data, error } = await db
            .from("schema_diagrams")
            .update({ ...record, updated_at: new Date().toISOString() })
            .eq("id", (existing as { id: string }).id)
            .select()
            .single();
          if (error) throw error;
          saved = data;
        } else {
          const { data, error } = await db.from("schema_diagrams").insert(record).select().single();
          if (error) throw error;
          saved = data;
        }
        return { content: [{ type: "text", text: `Diagram saved:\n${JSON.stringify(toDiagram(saved as Record<string, unknown>), null, 2)}` }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );
}
