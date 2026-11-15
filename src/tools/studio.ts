import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { getMainClient } from "../supabase.js";
import {
  ListStudioDocsSchema,
  GetStudioDocSchema,
  CreateStudioDocSchema,
  UpdateStudioDocSchema,
  DeleteStudioDocSchema,
  ListStudioAssetsSchema,
  CreateStudioAssetSchema,
  ListStudioLinksSchema,
  CreateStudioLinkSchema,
} from "../schemas.js";
import { toCamelCase, handleError, AUTH_USER_ID } from "../utils.js";

/**
 * Studio is the studio's own record: the documents it writes (terms, vision,
 * goals), the brand assets it hands out, and the sites it runs on.
 *
 * Deliberately unlike `jobs` and `team`:
 *   - No guard triggers, so the secret key writes fine. The one thing that
 *     still has to be explicit is `workspace_id`/`created_by`/`updated_by`,
 *     because their defaults call `current_workspace()` and `auth.uid()`,
 *     both of which are NULL without a JWT. Omitting them is not a permission
 *     error, it is a null-column error, and it reads like one.
 *   - `studio-brand` is a PUBLIC bucket. Assets therefore store a storage path
 *     (or an external URL), never a signed URL: a signed link expires and the
 *     download button turns into a 404.
 *
 * Reads need `studio:view`; writes need `studio:edit`, which no seeded role
 * holds. The owner has everything.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function slugify(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "document";
}

/** Slug must be unique per workspace; suffix rather than fail on a collision. */
async function uniqueSlug(
  db: ReturnType<typeof getMainClient>,
  base: string,
  ignoreId?: string
): Promise<string> {
  const { data, error } = await db
    .from("studio_docs")
    .select("id,slug")
    .eq("workspace_id", AUTH_USER_ID)
    .ilike("slug", `${base}%`);
  if (error) throw error;

  const taken = new Set(
    ((data ?? []) as Record<string, unknown>[])
      .filter((row) => row.id !== ignoreId)
      .map((row) => String(row.slug))
  );
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base}-${n}`)) n += 1;
  return `${base}-${n}`;
}

async function loadDoc(db: ReturnType<typeof getMainClient>, ref: string) {
  const query = db.from("studio_docs").select("*").eq("workspace_id", AUTH_USER_ID);
  const { data, error } = UUID_RE.test(ref.trim())
    ? await query.eq("id", ref.trim()).maybeSingle()
    : await query.eq("slug", ref.trim()).maybeSingle();
  if (error) throw error;
  if (!data) throw new Error(`No studio document matches "${ref}".`);
  return data as Record<string, unknown>;
}

export function registerStudioTools(server: McpServer) {
  server.registerTool(
    "framestudio_list_studio_docs",
    {
      title: "List Studio Documents",
      description: `The studio's own documents - terms, vision, goals, playbooks - with slug, title and summary. Bodies are omitted here; fetch one with framestudio_get_studio_doc.`,
      inputSchema: ListStudioDocsSchema.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        let query = db
          .from("studio_docs")
          .select("id,slug,title,summary,sort_order,updated_at")
          .eq("workspace_id", AUTH_USER_ID);

        if (params.search) {
          query = query.or(
            `title.ilike.%${params.search}%,summary.ilike.%${params.search}%,body.ilike.%${params.search}%`
          );
        }

        const { data, error } = await query
          .order("sort_order", { ascending: true })
          .order("title", { ascending: true })
          .range(params.offset, params.offset + params.limit - 1);
        if (error) throw error;

        const rows = (data ?? []) as Record<string, unknown>[];
        return {
          content: [
            {
              type: "text",
              text: rows.length
                ? JSON.stringify(toCamelCase(rows), null, 2)
                : "_No studio documents yet. The Studio page ships empty on purpose - it is data the owner writes._",
            },
          ],
        };
      } catch (e) {
        return { content: [{ type: "text", text: handleError(e) }] };
      }
    }
  );

  server.registerTool(
    "framestudio_get_studio_doc",
    {
      title: "Get Studio Document",
      description: `One studio document in full, including its markdown body. Accepts a slug or a UUID.`,
      inputSchema: GetStudioDocSchema.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        const doc = await loadDoc(db, params.doc);
        return { content: [{ type: "text", text: JSON.stringify(toCamelCase(doc), null, 2) }] };
      } catch (e) {
        return { content: [{ type: "text", text: handleError(e) }] };
      }
    }
  );

  server.registerTool(
    "framestudio_create_studio_doc",
    {
      title: "Create Studio Document",
      description: `Write a new studio document. The slug is derived from the title unless given, and made unique by suffixing rather than failing. Body is markdown.`,
      inputSchema: CreateStudioDocSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        const slug = await uniqueSlug(db, params.slug ?? slugify(params.title));

        const { data, error } = await db
          .from("studio_docs")
          .insert({
            workspace_id: AUTH_USER_ID,
            created_by: AUTH_USER_ID,
            updated_by: AUTH_USER_ID,
            slug,
            title: params.title,
            summary: params.summary ?? null,
            body: params.body ?? "",
            sort_order: params.sortOrder ?? 0,
          })
          .select("id,slug,title,summary,sort_order,updated_at")
          .single();
        if (error) throw error;

        return {
          content: [
            {
              type: "text",
              text: `Studio document created (slug: ${slug}).\n\n${JSON.stringify(toCamelCase(data), null, 2)}`,
            },
          ],
        };
      } catch (e) {
        return { content: [{ type: "text", text: handleError(e) }] };
      }
    }
  );

  server.registerTool(
    "framestudio_update_studio_doc",
    {
      title: "Update Studio Document",
      description: `Edit a studio document. Only pass what changes. Renaming the title does not move the slug unless you pass one, so existing links keep working.`,
      inputSchema: UpdateStudioDocSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        const before = await loadDoc(db, params.doc);

        const patch: Record<string, unknown> = {
          updated_by: AUTH_USER_ID,
          // No trigger bumps this column - the dashboard stamps it on every
          // write (writeStudio in DataContext), so the tool must too or the
          // list sorts by a date that never moves.
          updated_at: new Date().toISOString(),
        };
        if (params.title !== undefined) patch.title = params.title;
        if (params.summary !== undefined) patch.summary = params.summary;
        if (params.body !== undefined) patch.body = params.body;
        if (params.sortOrder !== undefined) patch.sort_order = params.sortOrder;
        if (params.slug !== undefined) {
          patch.slug = await uniqueSlug(db, slugify(params.slug), before.id as string);
        }

        const { data, error } = await db
          .from("studio_docs")
          .update(patch)
          .eq("id", before.id)
          .eq("workspace_id", AUTH_USER_ID)
          .select("id,slug,title,summary,sort_order,updated_at")
          .single();
        if (error) throw error;

        const slugNote =
          patch.slug && patch.slug !== before.slug
            ? `\n\nSlug changed ${before.slug} -> ${patch.slug}. Any link to the old slug now 404s.`
            : "";
        return {
          content: [
            {
              type: "text",
              text: `Updated "${data.title}".${slugNote}\n\n${JSON.stringify(toCamelCase(data), null, 2)}`,
            },
          ],
        };
      } catch (e) {
        return { content: [{ type: "text", text: handleError(e) }] };
      }
    }
  );

  server.registerTool(
    "framestudio_delete_studio_doc",
    {
      title: "Delete Studio Document",
      description: `Delete a studio document permanently. There is no archive column on this table, so this is not reversible - prefer editing the body if the content may be wanted later.`,
      inputSchema: DeleteStudioDocSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        const doc = await loadDoc(db, params.doc);
        const { error } = await db
          .from("studio_docs")
          .delete()
          .eq("id", doc.id)
          .eq("workspace_id", AUTH_USER_ID);
        if (error) throw error;

        return { content: [{ type: "text", text: `Deleted "${doc.title}" (${doc.slug}).` }] };
      } catch (e) {
        return { content: [{ type: "text", text: handleError(e) }] };
      }
    }
  );

  server.registerTool(
    "framestudio_list_studio_assets",
    {
      title: "List Studio Assets",
      description: `Brand assets (logos, wordmarks, marks) with their variant, format and where they live. The studio-brand bucket is public, so a storagePath is directly downloadable.`,
      inputSchema: ListStudioAssetsSchema.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        let query = db
          .from("studio_assets")
          .select("id,name,kind,variant,format,storage_path,external_url,description,sort_order,updated_at")
          .eq("workspace_id", AUTH_USER_ID);
        if (params.kind) query = query.eq("kind", params.kind);

        const { data, error } = await query
          .order("sort_order", { ascending: true })
          .order("name", { ascending: true });
        if (error) throw error;

        const rows = (data ?? []) as Record<string, unknown>[];
        return {
          content: [
            {
              type: "text",
              text: rows.length
                ? JSON.stringify(toCamelCase(rows), null, 2)
                : "_No brand assets recorded yet._",
            },
          ],
        };
      } catch (e) {
        return { content: [{ type: "text", text: handleError(e) }] };
      }
    }
  );

  server.registerTool(
    "framestudio_create_studio_asset",
    {
      title: "Create Studio Asset",
      description: `Record a brand asset. Give a storagePath inside the public studio-brand bucket, or an externalUrl if it lives elsewhere - never a signed URL, which expires and turns the download into a dead button.`,
      inputSchema: CreateStudioAssetSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        if (!params.storagePath && !params.externalUrl) {
          throw new Error(
            "Give either storagePath (in the studio-brand bucket) or externalUrl - an asset row with neither cannot be downloaded."
          );
        }

        const { data, error } = await db
          .from("studio_assets")
          .insert({
            workspace_id: AUTH_USER_ID,
            created_by: AUTH_USER_ID,
            updated_by: AUTH_USER_ID,
            name: params.name,
            kind: params.kind ?? "logo",
            variant: params.variant ?? null,
            format: params.format ?? "png",
            storage_path: params.storagePath ?? null,
            external_url: params.externalUrl ?? null,
            description: params.description ?? null,
            sort_order: params.sortOrder ?? 0,
          })
          .select()
          .single();
        if (error) throw error;

        return {
          content: [
            {
              type: "text",
              text: `Brand asset recorded: ${params.name}.\n\n${JSON.stringify(toCamelCase(data), null, 2)}`,
            },
          ],
        };
      } catch (e) {
        return { content: [{ type: "text", text: handleError(e) }] };
      }
    }
  );

  server.registerTool(
    "framestudio_list_studio_links",
    {
      title: "List Studio Links",
      description: `The sites and external places the studio runs on - live sites, dashboards, repos, social profiles - as recorded on the Studio page.`,
      inputSchema: ListStudioLinksSchema.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      try {
        const db = getMainClient();
        const { data, error } = await db
          .from("studio_links")
          .select("id,label,url,description,kind,icon,sort_order,updated_at")
          .eq("workspace_id", AUTH_USER_ID)
          .order("sort_order", { ascending: true })
          .order("label", { ascending: true });
        if (error) throw error;

        const rows = (data ?? []) as Record<string, unknown>[];
        return {
          content: [
            {
              type: "text",
              text: rows.length
                ? JSON.stringify(toCamelCase(rows), null, 2)
                : "_No studio links recorded yet._",
            },
          ],
        };
      } catch (e) {
        return { content: [{ type: "text", text: handleError(e) }] };
      }
    }
  );

  server.registerTool(
    "framestudio_create_studio_link",
    {
      title: "Create Studio Link",
      description: `Record a site or external place the studio runs on. Full URLs with a scheme, or the page will render a link that goes nowhere.`,
      inputSchema: CreateStudioLinkSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        if (!/^https?:\/\//i.test(params.url)) {
          throw new Error(
            `"${params.url}" is not a full URL. Add the scheme, e.g. https://framestudio.co.ke.`
          );
        }

        const { data, error } = await db
          .from("studio_links")
          .insert({
            workspace_id: AUTH_USER_ID,
            created_by: AUTH_USER_ID,
            updated_by: AUTH_USER_ID,
            label: params.label,
            url: params.url,
            description: params.description ?? null,
            kind: params.kind ?? "internal",
            icon: params.icon ?? "site",
            sort_order: params.sortOrder ?? 0,
          })
          .select()
          .single();
        if (error) throw error;

        return {
          content: [
            {
              type: "text",
              text: `Studio link recorded: ${params.label}.\n\n${JSON.stringify(toCamelCase(data), null, 2)}`,
            },
          ],
        };
      } catch (e) {
        return { content: [{ type: "text", text: handleError(e) }] };
      }
    }
  );
}
