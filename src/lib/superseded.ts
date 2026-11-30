/**
 * Read tools that `framestudio_find`, `framestudio_get` and
 * `framestudio_today` answer better, and which therefore leave the default
 * surface when `FS_COMPAT=0`.
 *
 * Only the studio read tools are left here: every other domain has already been
 * converted or deleted outright, so there is nothing to hide. A name listed here
 * MUST still be registered — `npm test` asserts it, so a typo cannot leave a
 * tool on the surface forever and a deleted tool cannot linger as a ghost.
 */
export const SUPERSEDED_BY_READ = [
  "framestudio_list_studio_docs",
  "framestudio_list_studio_assets",
  "framestudio_list_studio_library",
  "framestudio_get_studio_doc",
] as const;
