import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { getMainClient } from "../supabase.js";
import {
  ListAgentsSchema,
  ListLeadsSchema,
  ListConversationsSchema,
} from "../schemas.js";
import { toCamelCase, handleError } from "../utils.js";

export function registerAgentTools(server: McpServer) {
  server.registerTool(
    "framestudio_list_agents",
    {
      title: "List Agents",
      description:
        "List FrameStudio AI agent statuses (name, role, status, current lead/action, messages handled, last active, department). Mirrors the Agent Status page.",
      inputSchema: ListAgentsSchema.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      try {
        const db = getMainClient();
        const { data, error } = await db.from("agent_status").select("*").order("agent_name");
        if (error) throw error;
        return { content: [{ type: "text", text: JSON.stringify(toCamelCase(data), null, 2) }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_list_leads",
    {
      title: "List Leads",
      description:
        "List sales leads. Filter by status (e.g. qualifying/qualified/closed-won).",
      inputSchema: ListLeadsSchema.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        let query = db.from("leads").select("*");
        if (params.status) query = query.eq("status", params.status);
        query = query.order("created_at", { ascending: false }).range(params.offset, params.offset + params.limit - 1);
        const { data, error } = await query;
        if (error) throw error;
        return { content: [{ type: "text", text: JSON.stringify(toCamelCase(data), null, 2) }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_list_conversations",
    {
      title: "List Conversations",
      description:
        "List recent agent/lead conversation messages with lead phone + name. Filter by leadId.",
      inputSchema: ListConversationsSchema.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        let query = db
          .from("conversations")
          .select("lead_id, role, message, timestamp, leads!inner(phone, name)")
          .order("timestamp", { ascending: false })
          .limit(params.limit);
        if (params.leadId) query = query.eq("lead_id", params.leadId);
        const { data, error } = await query;
        if (error) throw error;
        return { content: [{ type: "text", text: JSON.stringify(toCamelCase(data), null, 2) }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );
}
