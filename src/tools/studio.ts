import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { actorId, getDb, type Db } from "../supabase.js";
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
  ListStudioLibrarySchema,
  CreateStudioLibraryEntrySchema,
  UpdateStudioLibraryEntrySchema,
} from "../schemas.js";
import { toCamelCase, handleError } from "../utils.js";
import { registerDomain } from "../lib/actions.js";
import type { z } from "zod";

/**
 * Studio is the studio's own record: the documents it writes (terms, vision,
 * goals), the brand assets it hands out, the sites it runs on, and the Library —
 * the shelf of repos, libraries, sites, tools and articles worth passing on.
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
  db: Db,
  base: string,
  ignoreId?: string
): Promise<string> {
  const { data, error } = await db
    .from("studio_docs")
    .select("id,slug")
    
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

async function loadDoc(db: Db, ref: string) {
  const query = db.from("studio_docs").select("*");
  const { data, error } = UUID_RE.test(ref.trim())
    ? await query.eq("id", ref.trim()).maybeSingle()
    : await query.eq("slug", ref.trim()).maybeSingle();
  if (error) throw error;
  if (!data) throw new Error(`No studio document matches "${ref}".`);
  return data as Record<string, unknown>;
}

// ── The Library ──────────────────────────────────────────────────────────────
//
// A port of the rules in the dashboard's src/lib/library.js, not a second
// opinion: the same tag cap, the same address normalisation, the same "is this
// the find we already have" question. That file is dependency-free so both
// sides can hold the rule without one importing the other's bundle.

const LIBRARY_MAX_TAGS = 8;
const LIBRARY_MAX_TAG_LENGTH = 24;

const ALLOWED_SCHEME = /^(https?:|mailto:)/i;
const BARE_HOST = /^[a-z0-9-]+(\.[a-z0-9-]+)+([/?#].*)?$/i;

/**
 * A URL this app is willing to put in an href, or null.
 *
 * Refuses schemes that execute (the owner can paste `javascript:` as easily as
 * anyone) and repairs a bare `sileo.dev` to `https://sileo.dev` rather than
 * storing a relative address that opens `/studio/sileo.dev`.
 */
function safeExternalUrl(value: string | undefined): string | null {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  if (ALLOWED_SCHEME.test(raw)) return raw;
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) return null;
  if (BARE_HOST.test(raw) && !/\s/.test(raw)) return `https://${raw}`;
  return null;
}

/** The address two entries are compared by: scheme/www/slash/fragment are noise. */
function libraryUrlKey(url: string | undefined): string {
  const safe = safeExternalUrl(url);
  if (!safe) return "";
  try {
    const parsed = new URL(safe);
    const path = parsed.pathname.replace(/\/+$/, "");
    return `${parsed.protocol}//${parsed.host.replace(/^www\./, "").toLowerCase()}${path}${parsed.search}`;
  } catch {
    return "";
  }
}

/** `"a, b ,a"` → `["a","b"]`, capped and deduped the way the editor does it. */
function parseTags(value: string[] | string | undefined): string[] {
  const parts = Array.isArray(value) ? value : String(value ?? "").split(",");
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const part of parts) {
    const tag = String(part ?? "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, LIBRARY_MAX_TAG_LENGTH);
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(tag);
    if (tags.length >= LIBRARY_MAX_TAGS) break;
  }
  return tags;
}

/** By UUID, or by exact title — the shelf has no slug, and titles are what people say. */
async function loadLibraryEntry(db: Db, ref: string) {
  const trimmed = ref.trim();
  if (UUID_RE.test(trimmed)) {
    const { data, error } = await db
      .from("studio_library")
      .select("*")
      
      .eq("id", trimmed)
      .maybeSingle();
    if (error) throw error;
    if (!data) throw new Error(`No library entry has the id "${trimmed}".`);
    return data as Record<string, unknown>;
  }

  // Matched in JS rather than with ilike: `%` and `_` are wildcards there, and
  // a title is allowed to contain either.
  const { data, error } = await db
    .from("studio_library")
    .select("id,title")
    ;
  if (error) throw error;
  const wanted = trimmed.toLowerCase();
  const hit = ((data ?? []) as Record<string, unknown>[]).find(
    (row) => String(row.title ?? "").trim().toLowerCase() === wanted
  );
  if (!hit) throw new Error(`No library entry is titled "${trimmed}".`);

  const row = await db
    .from("studio_library")
    .select("*")
    .eq("id", hit.id)
    
    .maybeSingle();
  if (row.error) throw row.error;
  if (!row.data) throw new Error(`No library entry is titled "${trimmed}".`);
  return row.data as Record<string, unknown>;
}

/** The existing card this entry duplicates, or null. */
async function findLibraryDuplicate(
  db: Db,
  { title, url }: { title?: string; url?: string },
  ignoreId?: string
) {
  const { data, error } = await db
    .from("studio_library")
    .select("id,title,url")
    ;
  if (error) throw error;

  const key = libraryUrlKey(url);
  const name = String(title ?? "").trim().toLowerCase();
  for (const row of (data ?? []) as Record<string, unknown>[]) {
    if (ignoreId && row.id === ignoreId) continue;
    if (key && libraryUrlKey(String(row.url ?? "")) === key) return row;
    if (name && String(row.title ?? "").trim().toLowerCase() === name) return row;
  }
  return null;
}

export function registerStudioTools(server: McpServer) {
    // ── one tool, seven actions ────────────────────────────────────────────────
  // The studio's own record: documents, brand assets, the sites it runs on, and
  // the Library. Reading is framestudio_find / framestudio_get type=doc|asset|library;
  // studio_links has no read kind yet, so it keeps a list of its own.
  registerDomain(server, {
    name: "framestudio_studio",
    title: "Studio",
    description: `The studio's own record: documents (terms, vision, goals), brand assets, and the Library shelf of finds. Writing needs studio:edit except the Library, which the team writes - a passing note from a colleague is the point of that shelf, and "passed" is a status rather than a delete so the next person finds out it was tried.`,
    actions: {
      "doc.create": {
        summary: "Write a studio document (slug derived from the title, made unique)",
        schema: CreateStudioDocSchema,
        run: async (params) => {
          const p = params as z.infer<typeof CreateStudioDocSchema>;
          const db = await getDb();
          const slug = await uniqueSlug(db, p.slug ?? slugify(p.title));

          const { data, error } = await db
            .from("studio_docs")
            .insert({
              created_by: await actorId(),
              updated_by: await actorId(),
              slug,
              title: p.title,
              summary: p.summary ?? null,
              body: p.body ?? "",
              sort_order: p.sortOrder ?? 0,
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
        },
      },

      "doc.update": {
        summary: "Edit a document; renaming the title does not move the slug",
        schema: UpdateStudioDocSchema,
        run: async (params) => {
          const p = params as z.infer<typeof UpdateStudioDocSchema>;
          const db = await getDb();
          const before = await loadDoc(db, p.doc);

          const patch: Record<string, unknown> = {
            updated_by: await actorId(),
            // No trigger bumps this column - the dashboard stamps it on every
            // write (writeStudio in DataContext), so the tool must too or the
            // list sorts by a date that never moves.
            updated_at: new Date().toISOString(),
          };
          if (p.title !== undefined) patch.title = p.title;
          if (p.summary !== undefined) patch.summary = p.summary;
          if (p.body !== undefined) patch.body = p.body;
          if (p.sortOrder !== undefined) patch.sort_order = p.sortOrder;
          if (p.slug !== undefined) {
            patch.slug = await uniqueSlug(db, slugify(p.slug), before.id as string);
          }

          const { data, error } = await db
            .from("studio_docs")
            .update(patch)
            .eq("id", before.id)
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
        },
      },

      "doc.delete": {
        summary: "Delete a document permanently (no archive column)",
        schema: DeleteStudioDocSchema,
        run: async (params) => {
          const p = params as z.infer<typeof DeleteStudioDocSchema>;
          const db = await getDb();
          const doc = await loadDoc(db, p.doc);
          const { error } = await db.from("studio_docs").delete().eq("id", doc.id);
          if (error) throw error;
          return { content: [{ type: "text", text: `Deleted "${doc.title}" (${doc.slug}).` }] };
        },
      },

      "asset.create": {
        summary: "Record a brand asset (a studio-brand path or an external URL)",
        schema: CreateStudioAssetSchema,
        run: async (params) => {
          const p = params as z.infer<typeof CreateStudioAssetSchema>;
          const db = await getDb();
          if (!p.storagePath && !p.externalUrl) {
            throw new Error(
              "Give either storagePath (in the studio-brand bucket) or externalUrl - an asset row with neither cannot be downloaded."
            );
          }

          const { data, error } = await db
            .from("studio_assets")
            .insert({
              created_by: await actorId(),
              updated_by: await actorId(),
              name: p.name,
              kind: p.kind ?? "logo",
              variant: p.variant ?? null,
              format: p.format ?? "png",
              storage_path: p.storagePath ?? null,
              external_url: p.externalUrl ?? null,
              description: p.description ?? null,
              sort_order: p.sortOrder ?? 0,
            })
            .select()
            .single();
          if (error) throw error;

          return {
            content: [
              {
                type: "text",
                text: `Brand asset recorded: ${p.name}.\n\n${JSON.stringify(toCamelCase(data), null, 2)}`,
              },
            ],
          };
        },
      },

      "link.create": {
        summary: "Record a site or external place the studio runs on",
        schema: CreateStudioLinkSchema,
        run: async (params) => {
          const p = params as z.infer<typeof CreateStudioLinkSchema>;
          const db = await getDb();
          if (!/^https?:\/\//i.test(p.url)) {
            throw new Error(`"${p.url}" is not a full URL. Add the scheme, e.g. https://framestudio.co.ke.`);
          }

          const { data, error } = await db
            .from("studio_links")
            .insert({
              created_by: await actorId(),
              updated_by: await actorId(),
              label: p.label,
              url: p.url,
              description: p.description ?? null,
              kind: p.kind ?? "internal",
              icon: p.icon ?? "site",
              sort_order: p.sortOrder ?? 0,
            })
            .select()
            .single();
          if (error) throw error;

          return {
            content: [
              {
                type: "text",
                text: `Studio link recorded: ${p.label}.\n\n${JSON.stringify(toCamelCase(data), null, 2)}`,
              },
            ],
          };
        },
      },

      "library.create": {
        summary: "Put a find on the Library shelf (refuses an obvious duplicate)",
        schema: CreateStudioLibraryEntrySchema,
        run: async (params) => {
          const p = params as z.infer<typeof CreateStudioLibraryEntrySchema>;
          const db = await getDb();
          const title = p.title.trim();
          if (!title) throw new Error("A library entry needs a title - the name someone would recognise.");

          const url = safeExternalUrl(p.url);
          if (!url) {
            throw new Error(
              `"${p.url}" is not an address this app will link to. Something like https://sileo.dev works.`
            );
          }

          if (!p.allowDuplicate) {
            const existing = await findLibraryDuplicate(db, { title, url });
            if (existing) {
              throw new Error(
                `That find is already on the shelf as "${existing.title}" (${existing.url}). Update that card with action library.update instead, or pass allowDuplicate: true if this really is a second entry.`
              );
            }
          }

          const { data, error } = await db
            .from("studio_library")
            .insert({
              added_by: await actorId(),
              updated_by: await actorId(),
              title,
              url,
              kind: p.kind ?? "site",
              status: p.status ?? "worth",
              summary: p.summary ?? null,
              note: p.note ?? null,
              tags: parseTags(p.tags),
            })
            .select()
            .single();
          if (error) throw error;

          return {
            content: [
              {
                type: "text",
                text: `Added "${title}" to the Library.\n\n${JSON.stringify(toCamelCase(data), null, 2)}`,
              },
            ],
          };
        },
      },

      "library.update": {
        summary: "Edit a find: move worth -> using, add the pass reason, fix a summary",
        schema: UpdateStudioLibraryEntrySchema,
        run: async (params) => {
          const p = params as z.infer<typeof UpdateStudioLibraryEntrySchema>;
          const db = await getDb();
          const before = await loadLibraryEntry(db, p.entry);

          const patch: Record<string, unknown> = {
            updated_by: await actorId(),
            // No trigger stamps this - the dashboard writes it on every save, and
            // the shelf is ordered by created_at, so this is provenance not sorting.
            updated_at: new Date().toISOString(),
          };

          if (p.title !== undefined) {
            const title = p.title.trim();
            if (!title) throw new Error("A library entry needs a title.");
            patch.title = title;
          }
          if (p.url !== undefined) {
            const url = safeExternalUrl(p.url);
            if (!url) {
              throw new Error(
                `"${p.url}" is not an address this app will link to. Something like https://sileo.dev works.`
              );
            }
            patch.url = url;
          }
          if (p.kind !== undefined) patch.kind = p.kind;
          if (p.status !== undefined) patch.status = p.status;
          if (p.summary !== undefined) patch.summary = p.summary;
          if (p.note !== undefined) patch.note = p.note;
          if (p.tags !== undefined) patch.tags = parseTags(p.tags);

          const { data, error } = await db
            .from("studio_library")
            .update(patch)
            .eq("id", before.id as string)
            .select()
            .single();
          if (error) throw error;

          return {
            content: [
              {
                type: "text",
                text: `Updated "${data.title}" (${data.status}).\n\n${JSON.stringify(toCamelCase(data), null, 2)}`,
              },
            ],
          };
        },
      },
    },
  });
}
