/* eslint-disable @typescript-eslint/no-explicit-any */

// ── Case conversion ──────────────────────────────────────────────────────────

function toCamel(str: string): string {
  return str.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
}

function toSnake(str: string): string {
  return str.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
}

export function toCamelCase(obj: any): any {
  if (Array.isArray(obj)) return obj.map(toCamelCase);
  if (obj !== null && typeof obj === "object" && !(obj instanceof Date)) {
    return Object.fromEntries(
      Object.entries(obj).map(([k, v]) => [toCamel(k), toCamelCase(v)])
    );
  }
  return obj;
}

export function toSnakeCase(obj: any): any {
  if (Array.isArray(obj)) return obj.map(toSnakeCase);
  if (obj !== null && typeof obj === "object" && !(obj instanceof Date)) {
    return Object.fromEntries(
      Object.entries(obj).map(([k, v]) => [toSnake(k), toSnakeCase(v)])
    );
  }
  return obj;
}

// ── Formatting ───────────────────────────────────────────────────────────────

export function formatMarkdownTable(rows: Record<string, unknown>[], cols: string[]): string {
  if (!rows.length) return "_No results._";
  const header = cols.join(" | ");
  const sep = cols.map(() => "---").join(" | ");
  const lines = rows.map((r) =>
    cols.map((c) => String(r[c] ?? "")).join(" | ")
  );
  return [header, sep, ...lines].join("\n");
}

// ── Error handling ───────────────────────────────────────────────────────────

export function handleError(error: unknown): string {
  if (error instanceof Error) {
    return `Error: ${error.message}`;
  }
  // PostgREST errors are plain objects, not Error instances, so `String()` on
  // them yields the useless "[object Object]" — which is how a NOT NULL
  // violation on every focus-item insert went unnoticed. Surface the fields.
  if (error && typeof error === "object") {
    const e = error as { message?: string; details?: string; hint?: string; code?: string };
    const parts = [e.message ?? "Unknown database error"];
    if (e.code) parts.push(`(code ${e.code})`);
    if (e.details) parts.push(`— ${e.details}`);
    if (e.hint) parts.push(`Hint: ${e.hint}`);
    return `Error: ${parts.join(" ")}`;
  }
  return `Error: ${String(error)}`;
}

// ── Auth UUID (seed data owner) ─────────────────────────────────────────────

export const AUTH_USER_ID = "3c758dfd-8bb0-4654-8d30-3ca8225a0381";
