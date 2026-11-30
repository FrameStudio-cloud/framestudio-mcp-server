import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { getActorClient, getMainClient } from "../supabase.js";
import {
  ListPortfolioSchema,
  GetPortfolioSchema,
  GetPortfolioBySlugSchema,
  CreatePortfolioSchema,
  UpdatePortfolioSchema,
  DeletePortfolioSchema,
} from "../schemas.js";
import { toCamelCase, toSnakeCase, handleError, AUTH_USER_ID } from "../utils.js";

function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

export function registerPortfolioTools(server: McpServer) {
  server.registerTool(
    "framestudio_list_portfolio",
    {
      title: "List Portfolio Projects",
      description: `List portfolio projects. Supports search by title/excerpt/tags, filtering by category (Websites/Bots/Dashboards), kind (project/design), site (all/framestudio/keel), and published status.

Returns: Array of portfolio project objects with fields: id, title, slug, category, kind, coverFit, excerpt, date, tags, liveUrl, site, published, coverPalette, sortOrder, screenshots, palette, fonts, stack, story.`,
      inputSchema: ListPortfolioSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        let query = db.from("portfolio_projects").select("*");
        if (params.category) query = query.eq("category", params.category);
        if (params.kind) query = query.eq("kind", params.kind);
        if (params.site) query = query.eq("site", params.site);
        if (params.published !== undefined) query = query.eq("published", params.published);
        if (params.search) {
          query = query.or(
            `title.ilike.%${params.search}%,excerpt.ilike.%${params.search}%,tags::text.ilike.%${params.search}%`
          );
        }
        query = query
          .order("sort_order", { ascending: true })
          .order("created_at", { ascending: false })
          .range(params.offset, params.offset + params.limit - 1);
        const { data, error } = await query;
        if (error) throw error;
        return { content: [{ type: "text", text: JSON.stringify(toCamelCase(data), null, 2) }] };
      } catch (e) {
        return { content: [{ type: "text", text: handleError(e) }] };
      }
    }
  );

  server.registerTool(
    "framestudio_get_portfolio",
    {
      title: "Get Portfolio Project",
      description: "Get a single portfolio project by ID with all fields including screenshots, palette, fonts, stack, and story.",
      inputSchema: GetPortfolioSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        const { data, error } = await db
          .from("portfolio_projects")
          .select("*")
          .eq("id", params.id)
          .single();
        if (error) throw error;
        return { content: [{ type: "text", text: JSON.stringify(toCamelCase(data), null, 2) }] };
      } catch (e) {
        return { content: [{ type: "text", text: handleError(e) }] };
      }
    }
  );

  server.registerTool(
    "framestudio_get_portfolio_by_slug",
    {
      title: "Get Portfolio by Slug",
      description: "Get a single portfolio project by its URL slug.",
      inputSchema: GetPortfolioBySlugSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        const { data, error } = await db
          .from("portfolio_projects")
          .select("*")
          .eq("slug", params.slug)
          .single();
        if (error) throw error;
        return { content: [{ type: "text", text: JSON.stringify(toCamelCase(data), null, 2) }] };
      } catch (e) {
        return { content: [{ type: "text", text: handleError(e) }] };
      }
    }
  );

  server.registerTool(
    "framestudio_create_portfolio",
    {
      title: "Create Portfolio Project",
      description: `Add a new portfolio project. If slug is omitted, it's auto-generated from the title.

Required: title. Everything else is optional with sensible defaults (category: "Websites", kind: "project", coverFit: "cover", site: "all", published: false).

Use kind: "design" for a single section — a hero, a console, a document — which lands on the design shelf at /portfolio/designs/<slug> rather than the work grid.`,
      inputSchema: CreatePortfolioSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (params) => {
      try {
        // `enforce_publish_cap()` requires portfolio:publish via team_can(),
        // which is {} without a JWT — so a publish runs as a real person.
        const db = params.published ? await getActorClient() : getMainClient();
        const slug = params.slug || slugify(params.title);
        const row = toSnakeCase({ ...params, slug });
        const { data, error } = await db
          .from("portfolio_projects")
          .insert(row)
          .select()
          .single();
        if (error) throw error;
        return {
          content: [{ type: "text", text: `Portfolio project created:\n${JSON.stringify(toCamelCase(data), null, 2)}` }],
        };
      } catch (e) {
        return { content: [{ type: "text", text: handleError(e) }] };
      }
    }
  );

  server.registerTool(
    "framestudio_update_portfolio",
    {
      title: "Update Portfolio Project",
      description: "Update an existing portfolio project. Only pass fields you want to change.",
      inputSchema: UpdatePortfolioSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        // Only the false -> true transition is guarded; editing a live entry is not.
        const { id, ...rest } = params;
        const db = rest.published === true ? await getActorClient() : getMainClient();
        const row = toSnakeCase({ ...rest, updatedAt: new Date().toISOString() });
        const { data, error } = await db
          .from("portfolio_projects")
          .update(row)
          .eq("id", id)
          .select()
          .single();
        if (error) throw error;
        return {
          content: [{ type: "text", text: `Portfolio project updated:\n${JSON.stringify(toCamelCase(data), null, 2)}` }],
        };
      } catch (e) {
        return { content: [{ type: "text", text: handleError(e) }] };
      }
    }
  );

  server.registerTool(
    "framestudio_delete_portfolio",
    {
      title: "Delete Portfolio Project",
      description: "Permanently delete a portfolio project.",
      inputSchema: DeletePortfolioSchema,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        const { error } = await db.from("portfolio_projects").delete().eq("id", params.id);
        if (error) throw error;
        return { content: [{ type: "text", text: `Portfolio project ${params.id} deleted.` }] };
      } catch (e) {
        return { content: [{ type: "text", text: handleError(e) }] };
      }
    }
  );
}
