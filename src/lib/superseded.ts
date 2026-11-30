/**
 * Read tools that `framestudio_find`, `framestudio_get` and
 * `framestudio_today` answer better, and which therefore leave the default
 * surface when `FS_COMPAT=0`.
 *
 * The list is EMPTY as of phase 3b: every per-table list/get tool has been
 * either deleted or folded into a domain, so there is nothing left to hide. The
 * mechanism stays because it costs one array — if a future domain adds a
 * per-table read tool, hiding it here is one line, and `npm test` fails if a
 * name in this list is not actually registered.
 */
export const SUPERSEDED_BY_READ: readonly string[] = [];
