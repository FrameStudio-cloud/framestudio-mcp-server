import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { z } from "zod";
import { getMainClient } from "../supabase.js";
import {
  CreateTimerSchema,
  UpdateTimerSchema,
  ToggleTimerSchema,
  ResetTimerSchema,
} from "../schemas.js";
import { toCamelCase, toSnakeCase, AUTH_USER_ID } from "../utils.js";
import { registerDomain } from "../lib/actions.js";

/**
 * Timers: elapsed (days since a milestone, runs continuously) and stopwatch
 * (pausable, accumulates). Listing is `framestudio_find type=timer`.
 *
 * timers is a personal table (`auth.uid() = user_id`), so it is read and
 * written with the service key, scoped to the owner by hand.
 */
export function registerTimerTools(server: McpServer) {
  registerDomain(server, {
    name: "framestudio_timer",
    title: "Timer",
    description: `Elapsed and stopwatch timers. "elapsed" counts from creation and never pauses; "stopwatch" accumulates while running. Listing is framestudio_find type=timer.`,
    actions: {
      create: {
        summary: "Start a timer (elapsed timers start running immediately)",
        schema: CreateTimerSchema,
        run: async (params) => {
          const p = params as z.infer<typeof CreateTimerSchema>;
          const db = getMainClient();
          const now = new Date().toISOString();
          const row = toSnakeCase({
            title: p.title,
            description: p.description,
            type: p.type,
            createdAt: now,
            startedAt: p.type === "elapsed" ? now : null,
            running: p.type === "elapsed",
            accumulatedMs: 0,
            updatedAt: now,
            userId: AUTH_USER_ID,
          });
          const { data, error } = await db.from("timers").insert(row).select().single();
          if (error) throw error;
          return {
            content: [{ type: "text", text: `Timer created:\n${JSON.stringify(toCamelCase(data), null, 2)}` }],
          };
        },
      },

      update: {
        summary: "Rename a timer or change its description",
        schema: UpdateTimerSchema,
        run: async (params) => {
          const p = params as z.infer<typeof UpdateTimerSchema>;
          const db = getMainClient();
          const { id, ...rest } = p;
          if (Object.keys(rest).length === 0) throw new Error("Nothing to change: pass at least one field.");
          const row = toSnakeCase({ ...rest, updatedAt: new Date().toISOString() });
          const { data, error } = await db.from("timers").update(row).eq("id", id).select().single();
          if (error) throw error;
          return {
            content: [{ type: "text", text: `Timer updated:\n${JSON.stringify(toCamelCase(data), null, 2)}` }],
          };
        },
      },

      toggle: {
        summary: "Pause or resume a stopwatch (no-op on elapsed timers)",
        schema: ToggleTimerSchema,
        run: async (params) => {
          const p = params as z.infer<typeof ToggleTimerSchema>;
          const db = getMainClient();
          const { data: current, error: fetchErr } = await db.from("timers").select("*").eq("id", p.id).single();
          if (fetchErr) throw fetchErr;
          const t = toCamelCase(current) as {
            type: string;
            running: boolean;
            accumulatedMs: number;
            startedAt: string | null;
          };
          if (t.type === "elapsed") {
            return {
              content: [
                {
                  type: "text",
                  text: "No-op: elapsed timers run continuously from creation (dashboard parity).",
                },
              ],
            };
          }
          const now = Date.now();
          const update: Record<string, unknown> = t.running
            ? {
                running: false,
                accumulated_ms: (t.accumulatedMs || 0) + (t.startedAt ? now - new Date(t.startedAt).getTime() : 0),
                started_at: null,
                updated_at: new Date().toISOString(),
              }
            : { running: true, started_at: new Date().toISOString(), updated_at: new Date().toISOString() };
          const { data, error } = await db.from("timers").update(update).eq("id", p.id).select().single();
          if (error) throw error;
          return {
            content: [
              {
                type: "text",
                text: `Timer ${t.running ? "paused" : "resumed"}:\n${JSON.stringify(toCamelCase(data), null, 2)}`,
              },
            ],
          };
        },
      },

      reset: {
        summary: "Restart an elapsed timer, or zero a stopwatch",
        schema: ResetTimerSchema,
        run: async (params) => {
          const p = params as z.infer<typeof ResetTimerSchema>;
          const db = getMainClient();
          const { data: current, error: fetchErr } = await db.from("timers").select("type").eq("id", p.id).single();
          if (fetchErr) throw fetchErr;
          const isElapsed = (current as { type: string }).type === "elapsed";
          const update = isElapsed
            ? { started_at: new Date().toISOString(), updated_at: new Date().toISOString() }
            : { running: false, accumulated_ms: 0, started_at: null, updated_at: new Date().toISOString() };
          const { data, error } = await db.from("timers").update(update).eq("id", p.id).select().single();
          if (error) throw error;
          return { content: [{ type: "text", text: `Timer reset:\n${JSON.stringify(toCamelCase(data), null, 2)}` }] };
        },
      },
    },
  });
}
