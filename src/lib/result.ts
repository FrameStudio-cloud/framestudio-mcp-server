import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

/**
 * MCP tool results carry an `isError` flag, and this server never set it: every
 * handler caught its own failure and returned `{ content: [{ text: "Error: …" }] }`,
 * which the protocol reports as a *successful* call. The model reads the prose,
 * sometimes says "done", and neither the client's error handling nor anything
 * logging tool outcomes ever sees a failure. A dead jobs API (no JWT secret
 * configured) therefore looked like a working one.
 *
 * Converting 100+ handlers by hand would be 100 chances to miss one, so the
 * conversion happens once, at registration, in `flagFailures()`.
 */

type TextContent = { type: "text"; text: string };
export type ToolResult = { content: TextContent[]; isError?: boolean };

const FAILED = /^Error:\s/;

/**
 * PostgREST errors are plain objects, not Error instances, so `String()` on them
 * yields the useless "[object Object]" — which is how a NOT NULL violation on
 * every focus-item insert went unnoticed.
 */
export function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object") {
    const e = error as { message?: string; details?: string; hint?: string; code?: string };
    const parts = [e.message ?? "Unknown database error"];
    if (e.code) parts.push(`(code ${e.code})`);
    if (e.details) parts.push(`— ${e.details}`);
    if (e.hint) parts.push(`Hint: ${e.hint}`);
    return parts.join(" ");
  }
  return String(error);
}

/** A failure a client can actually see failed. */
export function failure(error: unknown): ToolResult {
  return { content: [{ type: "text", text: `Error: ${describeError(error)}` }], isError: true };
}

/**
 * Wrap `registerTool` so every "Error: …" result is flagged as a failure, and a
 * handler that throws still returns the database's own words.
 */
export function flagFailures(server: McpServer): McpServer {
  const register = server.registerTool.bind(server) as (...args: unknown[]) => unknown;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (server as any).registerTool = (name: string, config: unknown, handler: (...a: any[]) => any) =>
    register(name, config, async (...args: unknown[]) => {
      let result: ToolResult;
      try {
        result = await handler(...args);
      } catch (error) {
        return failure(error);
      }
      const first = result?.content?.[0];
      if (first?.type === "text" && FAILED.test(first.text)) {
        return { ...result, isError: true };
      }
      return result;
    });

  return server;
}
