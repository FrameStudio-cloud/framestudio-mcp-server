/**
 * Read tools that `framestudio_find`, `framestudio_get` and
 * `framestudio_today` answer better, and which therefore leave the default
 * surface.
 *
 * They are only unregistered when `FS_COMPAT=0`. The default keeps them, so an
 * agent that knows the old names keeps working; flipping the flag is the one
 * change that shrinks the payload the model is charged for every turn.
 *
 * A name listed here MUST still be registered somewhere — `npm test` asserts it,
 * so a typo cannot leave a tool on the surface forever, and a tool that was
 * deleted outright cannot linger in this list as a ghost.
 *
 * Deliberately absent, because `find`/`get` do not do their job:
 *   get_job (a brief plus its thread and the legal next moves),
 *   list_team (role and effective capabilities), list_roles,
 *   list_studio_links, search_all, dashboard_summary.
 */
export const SUPERSEDED_BY_READ = [
  "framestudio_list_blogs",
  "framestudio_list_links",
  "framestudio_list_notifications",
  "framestudio_list_timers",
  "framestudio_list_craft_entries",
  "framestudio_list_schema_diagrams",
  "framestudio_list_studio_docs",
  "framestudio_list_studio_assets",
  "framestudio_list_studio_library",
  "framestudio_list_portfolio",
  "framestudio_list_pricing",
  "framestudio_get_blog",
  "framestudio_get_portfolio",
  "framestudio_get_portfolio_by_slug",
  "framestudio_get_pricing_item",
  "framestudio_get_studio_doc",
] as const;
