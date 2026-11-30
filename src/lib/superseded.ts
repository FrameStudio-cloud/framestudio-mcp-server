/**
 * Read tools that `framestudio_find`, `framestudio_get` and
 * `framestudio_today` answer better, and which therefore leave the default
 * surface.
 *
 * They are only unregistered when `FS_COMPAT=0`. The default keeps them, so an
 * agent that knows the old names keeps working; flipping the flag is the one
 * change that shrinks the payload the model is charged for every turn.
 *
 * Each entry maps to its replacement. Nothing here is `get_job` (a brief plus
 * its thread), `list_team` (role + effective capabilities), `list_roles`,
 * `list_studio_links`, `search_all` or `dashboard_summary` — those answer
 * questions `find`/`get` do not.
 */
export const SUPERSEDED_BY_READ = [
  "framestudio_list_clients",
  "framestudio_list_jobs",
  "framestudio_list_blogs",
  "framestudio_list_links",
  "framestudio_list_income",
  "framestudio_list_expenses",
  "framestudio_list_invoices",
  "framestudio_list_focus_items",
  "framestudio_list_notifications",
  "framestudio_list_timers",
  "framestudio_list_craft_entries",
  "framestudio_list_schema_diagrams",
  "framestudio_list_studio_docs",
  "framestudio_list_studio_assets",
  "framestudio_list_studio_library",
  "framestudio_list_portfolio",
  "framestudio_list_pricing",
  "framestudio_get_client",
  "framestudio_get_blog",
  "framestudio_get_invoice",
  "framestudio_get_portfolio",
  "framestudio_get_portfolio_by_slug",
  "framestudio_get_pricing_item",
  "framestudio_get_studio_doc",
] as const;
