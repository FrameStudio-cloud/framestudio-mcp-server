/**
 * PostgREST's `or=(...)` argument is a filter expression, not a search box. A
 * comma separates conditions and a paren opens a group, so user text used to
 * reach the parser raw:
 *
 *   search: "Kariuki, John"  -> PGRST100, failed to parse logic tree
 *   search: "Acme (K) Ltd"   -> []   (silently the wrong answer)
 *
 * `%` is the LIKE wildcard we add ourselves and `*` is its alias, so both are
 * stripped from the needle. What comes back is safe to interpolate as
 * `.ilike.`%<term>%`.
 */
const EXPRESSION_CHARS = /[%,()"*]/g;

export function searchTerm(input: string | undefined | null): string | null {
  if (!input) return null;
  const cleaned = input.replace(EXPRESSION_CHARS, " ").replace(/\s+/g, " ").trim();
  return cleaned.length ? cleaned : null;
}
