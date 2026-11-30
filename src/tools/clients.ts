import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { z } from "zod";
import { getDb } from "../supabase.js";
import {
  CreateClientSchema,
  UpdateClientSchema,
  DeleteClientSchema,
} from "../schemas.js";
import { toCamelCase, toSnakeCase } from "../utils.js";
import { registerDomain } from "../lib/actions.js";

/**
 * Clients: the directory the rest of the dashboard hangs off. Listing is
 * `framestudio_find type=client`; this is the write side.
 */
export function registerClientTools(server: McpServer) {
  registerDomain(server, {
    name: "framestudio_client",
    title: "Client",
    description: `The studio's client records. One row per client: contact, links, pipeline stage, project status and value. Invoices and payments are separate records that reference a client by name, so deleting a client does not delete its money.`,
    actions: {
      create: {
        summary: "Add a client to the directory",
        schema: CreateClientSchema,
        run: async (params) => {
          const p = params as z.infer<typeof CreateClientSchema>;
          const db = await getDb();
          const row = toSnakeCase(p);
          const { data, error } = await db.from("clients").insert(row).select().single();
          if (error) throw error;
          return {
            content: [{ type: "text", text: `Client created:\n${JSON.stringify(toCamelCase(data), null, 2)}` }],
          };
        },
      },

      update: {
        summary: "Change a client's fields, including pipeline stage",
        schema: UpdateClientSchema,
        run: async (params) => {
          const p = params as z.infer<typeof UpdateClientSchema>;
          const db = await getDb();
          const { id, ...rest } = p;
          if (Object.keys(rest).length === 0) throw new Error("Nothing to change: pass at least one field.");
          const row = toSnakeCase(rest);
          const { data, error } = await db.from("clients").update(row).eq("id", id).select().single();
          if (error) throw error;
          return {
            content: [{ type: "text", text: `Client updated:\n${JSON.stringify(toCamelCase(data), null, 2)}` }],
          };
        },
      },

      delete: {
        summary: "Delete a client profile permanently (invoices are kept)",
        schema: DeleteClientSchema,
        run: async (params) => {
          const p = params as z.infer<typeof DeleteClientSchema>;
          const db = await getDb();
          const { error } = await db.from("clients").delete().eq("id", p.id);
          if (error) throw error;
          return { content: [{ type: "text", text: `Client ${p.id} deleted.` }] };
        },
      },
    },
  });
}
