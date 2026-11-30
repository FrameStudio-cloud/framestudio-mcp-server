/**
 * The things this server can list and fetch, in one place.
 *
 * `framestudio_find` and `framestudio_get` both key off this list, and so does
 * the zod enum in `schemas.ts`, so a new domain is one entry rather than two
 * tool registrations that drift apart.
 */
export const FIND_KINDS = [
  "client",
  "job",
  "invoice",
  "focus",
  "link",
  "blog",
  "portfolio",
  "price",
  "team",
  "library",
  "doc",
  "asset",
  "timer",
  "notification",
  "expense",
  "income",
  "diagram",
  "lead",
  "agent",
  "conversation",
  "announcement",
  "craftbook",
] as const;

export type FindKind = (typeof FIND_KINDS)[number];
