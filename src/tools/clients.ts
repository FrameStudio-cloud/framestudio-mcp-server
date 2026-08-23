import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { getMainClient } from "../supabase.js";
import {
  ListClientsSchema,
  GetClientSchema,
  CreateClientSchema,
  UpdateClientSchema,
  DeleteClientSchema,
} from "../schemas.js";
import { toCamelCase, toSnakeCase, handleError, AUTH_USER_ID } from "../utils.js";

export function registerClientTools(server: McpServer) {
  server.registerTool(
    "framestudio_list_clients",
    {
      title: "List Clients",
      description: `List all clients from the FrameStudio dashboard. Supports search by name/business and filtering by pipeline stage.

Returns: Array of client objects with fields: id, name, business, email, phone, whatsapp, liveUrl, projectStatus, invoiceStatus, projectValue, stage, notes.`,
      inputSchema: ListClientsSchema.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        let query = db.from("clients").select("*").eq("user_id", AUTH_USER_ID);
        if (params.search) {
          query = query.or(`name.ilike.%${params.search}%,business.ilike.%${params.search}%`);
        }
        if (params.stage) {
          query = query.eq("stage", params.stage);
        }
        query = query.range(params.offset, params.offset + params.limit - 1);
        const { data, error } = await query;
        if (error) throw error;
        return { content: [{ type: "text", text: JSON.stringify(toCamelCase(data), null, 2) }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_get_client",
    {
      title: "Get Client",
      description: "Get a single client by ID with all fields.",
      inputSchema: GetClientSchema.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        const { data, error } = await db.from("clients").select("*").eq("id", params.id).single();
        if (error) throw error;
        return { content: [{ type: "text", text: JSON.stringify(toCamelCase(data), null, 2) }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_create_client",
    {
      title: "Create Client",
      description: "Add a new client to the FrameStudio dashboard.",
      inputSchema: CreateClientSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        const row = toSnakeCase({ ...params, userId: AUTH_USER_ID });
        const { data, error } = await db.from("clients").insert(row).select().single();
        if (error) throw error;
        return { content: [{ type: "text", text: `Client created:\n${JSON.stringify(toCamelCase(data), null, 2)}` }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_update_client",
    {
      title: "Update Client",
      description: "Update an existing client. Only pass fields you want to change.",
      inputSchema: UpdateClientSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        const { id, ...rest } = params;
        const row = toSnakeCase(rest);
        const { data, error } = await db.from("clients").update(row).eq("id", id).select().single();
        if (error) throw error;
        return { content: [{ type: "text", text: `Client updated:\n${JSON.stringify(toCamelCase(data), null, 2)}` }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_delete_client",
    {
      title: "Delete Client",
      description: "Permanently delete a client.",
      inputSchema: DeleteClientSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        const { error } = await db.from("clients").delete().eq("id", params.id);
        if (error) throw error;
        return { content: [{ type: "text", text: `Client ${params.id} deleted.` }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );
}
