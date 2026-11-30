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

// ── Response budget ──────────────────────────────────────────────────────────
//
// A list tool used to answer with 91KB of pretty-printed JSON for 33 rows,
// because every tool did `JSON.stringify(x, null, 2)` on `select *`. Pretty
// printing costs 13–29% and buys nothing a model can use, so above a threshold
// the payload is re-serialised compact. Below it, human-readable wins: the
// transcript is read by a person.
const PRETTY_LIMIT = 2000;
const SOFT_CAP = 24000;

export function budget(result: ToolResult): ToolResult {
  const first = result.content?.[0];
  if (!first || first.type !== "text" || result.isError) return result;
  if (first.text.length < PRETTY_LIMIT) return result;

  let parsed: unknown;
  try {
    parsed = JSON.parse(first.text);
  } catch {
    return result; // prose, markdown or a result with a lead-in sentence
  }

  let text = JSON.stringify(parsed);
  if (text.length > SOFT_CAP) {
    // Not truncated: silently cutting rows would make a page of results look
    // like the whole set. The hint goes in a SECOND content block on purpose —
    // appended to the JSON it would make the payload unparseable, which is how
    // this was caught.
    return {
      ...result,
      content: [
        { type: "text", text },
        {
          type: "text",
          text:
            `_${Math.round(text.length / 1024)}KB of results. Narrow it with a filter, ` +
            `a smaller limit, or the matching get_* tool if you only need one record._`,
        },
      ],
    };
  }
  return { ...result, content: [{ type: "text", text }] };
}

/**
 * Wrap `registerTool` so every "Error: …" result is flagged as a failure, and a
 * handler that throws still returns the database's own words. Also applies the
 * response budget, so no tool can quietly ship 90KB again.
 */
export function flagFailures(server: McpServer): McpServer {
  const register = server.registerTool.bind(server) as (...args: unknown[]) => unknown;
  const handles = new Map<string, { remove: () => void }>();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (server as any).__handles = handles;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (server as any).registerTool = (name: string, config: unknown, handler: (...a: any[]) => any) => {
    const handle = register(name, config, async (...args: unknown[]) => {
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
      return budget(result);
    }) as { remove: () => void };
    handles.set(name, handle);
    return handle;
  };

  return server;
}

/**
 * Unregister tools by name. Used by the lean surface: the read tools that
 * `find` / `get` / `today` replace are dropped at startup unless FS_COMPAT=1.
 */
export function dropTools(server: McpServer, names: readonly string[]): string[] {
  const handles = (server as unknown as { __handles?: Map<string, { remove: () => void }> })
    .__handles;
  if (!handles) throw new Error("dropTools() needs a server built by flagFailures()");
  const dropped: string[] = [];
  for (const name of names) {
    const handle = handles.get(name);
    if (!handle) continue;
    handle.remove();
    handles.delete(name);
    dropped.push(name);
  }
  return dropped;
}
