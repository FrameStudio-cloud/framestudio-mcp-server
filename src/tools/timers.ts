import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { getMainClient } from "../supabase.js";
import {
  ListTimersSchema,
  CreateTimerSchema,
  UpdateTimerSchema,
  ToggleTimerSchema,
  ResetTimerSchema,
} from "../schemas.js";
import { toCamelCase, toSnakeCase, handleError, AUTH_USER_ID } from "../utils.js";

export function registerTimerTools(server: McpServer) {
  server.registerTool(
    "framestudio_list_timers",
    {
      title: "List Timers",
      description: "List elapsed/stopwatch timers. Filter by running state.",
      inputSchema: ListTimersSchema.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        let query = db.from("timers").select("*").eq("user_id", AUTH_USER_ID);
        if (params.running !== undefined) query = query.eq("running", params.running);
        query = query.order("created_at", { ascending: false }).range(params.offset, params.offset + params.limit - 1);
        const { data, error } = await query;
        if (error) throw error;
        return { content: [{ type: "text", text: JSON.stringify(toCamelCase(data), null, 2) }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_create_timer",
    {
      title: "Create Timer",
      description:
        "Start a timer. elapsed = days-since-milestone (runs from creation), stopwatch = pausable. Elapsed timers start running immediately.",
      inputSchema: CreateTimerSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        const now = new Date().toISOString();
        const row = toSnakeCase({
          title: params.title,
          description: params.description,
          type: params.type,
          createdAt: now,
          startedAt: params.type === "elapsed" ? now : null,
          running: params.type === "elapsed",
          accumulatedMs: 0,
          updatedAt: now,
          userId: AUTH_USER_ID,
        });
        const { data, error } = await db.from("timers").insert(row).select().single();
        if (error) throw error;
        return { content: [{ type: "text", text: `Timer created:\n${JSON.stringify(toCamelCase(data), null, 2)}` }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_update_timer",
    {
      title: "Update Timer",
      description: "Rename a timer or edit its description/type. Only pass fields you want to change.",
      inputSchema: UpdateTimerSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        const { id, ...rest } = params;
        const row = toSnakeCase({ ...rest, updatedAt: new Date().toISOString() });
        const { data, error } = await db.from("timers").update(row).eq("id", id).select().single();
        if (error) throw error;
        return { content: [{ type: "text", text: `Timer updated:\n${JSON.stringify(toCamelCase(data), null, 2)}` }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_toggle_timer",
    {
      title: "Toggle Timer",
      description:
        "Pause a running stopwatch or resume a paused one (accumulates elapsed time). No-op on elapsed-type timers, mirroring the dashboard.",
      inputSchema: ToggleTimerSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        const { data: current, error: fetchErr } = await db.from("timers").select("*").eq("id", params.id).single();
        if (fetchErr) throw fetchErr;
        const t = toCamelCase(current) as {
          type: string; running: boolean; accumulatedMs: number; startedAt: string | null;
        };
        if (t.type === "elapsed") {
          return { content: [{ type: "text", text: "No-op: elapsed timers run continuously from creation (dashboard parity)." }] };
        }
        const now = Date.now();
        let update: Record<string, unknown>;
        if (t.running) {
          const extra = t.startedAt ? now - new Date(t.startedAt).getTime() : 0;
          update = { running: false, accumulated_ms: (t.accumulatedMs || 0) + extra, started_at: null, updated_at: new Date().toISOString() };
        } else {
          update = { running: true, started_at: new Date().toISOString(), updated_at: new Date().toISOString() };
        }
        const { data, error } = await db.from("timers").update(update).eq("id", params.id).select().single();
        if (error) throw error;
        return { content: [{ type: "text", text: `Timer ${t.running ? "paused" : "resumed"}:\n${JSON.stringify(toCamelCase(data), null, 2)}` }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_reset_timer",
    {
      title: "Reset Timer",
      description: "Restart an elapsed timer from now, or zero a stopwatch (stops + clears accumulated time).",
      inputSchema: ResetTimerSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        const { data: current, error: fetchErr } = await db.from("timers").select("type").eq("id", params.id).single();
        if (fetchErr) throw fetchErr;
        const isElapsed = (current as { type: string }).type === "elapsed";
        const update = isElapsed
          ? { started_at: new Date().toISOString(), updated_at: new Date().toISOString() }
          : { running: false, accumulated_ms: 0, started_at: null, updated_at: new Date().toISOString() };
        const { data, error } = await db.from("timers").update(update).eq("id", params.id).select().single();
        if (error) throw error;
        return { content: [{ type: "text", text: `Timer reset:\n${JSON.stringify(toCamelCase(data), null, 2)}` }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );
}
