import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { getMainClient, getOwnerClient } from "../supabase.js";
import {
  ListPricingSchema,
  GetPricingItemSchema,
  CreatePricingItemSchema,
  UpdatePricingItemSchema,
  DeletePricingItemSchema,
  PublishPricingSchema,
  GetPublishedPricingSchema,
} from "../schemas.js";
import { toCamelCase, handleError, AUTH_USER_ID } from "../utils.js";

/**
 * Pricing - the price list the website quotes from.
 *
 * Two things make this domain different from every other one in the server:
 *
 *  1. **Editing is not publishing.** The rows here are the working list; a
 *     website reads a `pricing_publications` snapshot written by
 *     `publish_pricing()`. So a tool that edits a figure changes nothing a
 *     customer can see until `framestudio_publish_pricing` is called, and the
 *     two must not be confused in a reply to the owner. Every item read back
 *     carries `state`: live, changed, or draft.
 *
 *  2. **Publishing needs a real identity.** `publish_pricing()` is a
 *     security-definer function that re-checks `team_can('pricing:publish')`,
 *     which reads `auth.uid()`. With the secret key there is no JWT and no
 *     workspace, so the call fails with "No workspace on this session" — it has
 *     to run as the owner via `getOwnerClient()`, exactly like the jobs writes.
 *     Reads and item writes use the secret key and pass `workspace_id` /
 *     `user_id` explicitly, the way every other domain here does.
 *
 * `pricing_amount_shape` is the real gate on what a price may look like: custom
 * carries no figure, range carries both, everything else carries one. The
 * helpers below reproduce it so the error names the fix rather than quoting a
 * constraint name at the owner.
 */

/** `numeric` arrives from PostgREST as a string ("15000.00") to keep precision. */
function figure(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Row = Record<string, unknown>;
type Mode = "fixed" | "from" | "range" | "custom";

async function latestPublishedAt(
  db: ReturnType<typeof getMainClient>
): Promise<string | null> {
  const { data, error } = await db
    .from("pricing_publications")
    .select("published_at")
    .eq("workspace_id", AUTH_USER_ID)
    .order("published_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return (data?.published_at as string | undefined) ?? null;
}

/**
 * Live / Needs publish / Draft, derived the way `lib/pricing.js` derives it in
 * the dashboard: `updated_at > published_at` is the whole answer, and an
 * excluded row is a draft whatever its timestamps say.
 */
function stateOf(row: Row, publishedAt: string | null): "live" | "changed" | "draft" {
  if (row.included === false) return "draft";
  if (!publishedAt) return "changed";
  return Date.parse(String(row.updated_at ?? 0)) > Date.parse(publishedAt)
    ? "changed"
    : "live";
}

function featuresOf(input?: string[] | string): string[] {
  const lines = Array.isArray(input) ? input : String(input ?? "").split("\n");
  return lines
    .map((line) => line.replace(/^[-•*]\s*/, "").trim())
    .filter(Boolean)
    .slice(0, 16);
}

/** The shape `pricing_amount_shape` enforces, resolved before the request. */
function resolveShape(
  mode: Mode,
  amount: unknown,
  amountMax: unknown
): { amount: number | null; amountMax: number | null } {
  if (mode === "custom") return { amount: null, amountMax: null };

  const low = figure(amount);
  const high = figure(amountMax);

  if (low === null) {
    throw new Error(
      `priceMode "${mode}" needs an amount in KES. Pass priceMode "custom" if there is no figure yet.`
    );
  }
  if (mode === "range") {
    if (high === null) {
      throw new Error('priceMode "range" needs amountMax as well as amount.');
    }
    if (high < low) {
      throw new Error("amountMax is lower than amount - the range reads backwards.");
    }
    return { amount: low, amountMax: high };
  }
  return { amount: low, amountMax: null };
}

async function loadItem(db: ReturnType<typeof getMainClient>, ref: string): Promise<Row> {
  const query = db.from("pricing_items").select("*").eq("workspace_id", AUTH_USER_ID);
  const { data, error } = UUID_RE.test(ref)
    ? await query.eq("id", ref).maybeSingle()
    : await query.ilike("name", ref).maybeSingle();
  if (error) throw error;
  if (!data) {
    throw new Error(
      `No pricing item matches "${ref}". List them with framestudio_list_pricing.`
    );
  }
  return data as Row;
}

async function nextSortOrder(db: ReturnType<typeof getMainClient>): Promise<number> {
  const { data, error } = await db
    .from("pricing_items")
    .select("sort_order")
    .eq("workspace_id", AUTH_USER_ID)
    .order("sort_order", { ascending: false })
    .limit(1);
  if (error) throw error;
  return Number((data?.[0] as Row | undefined)?.sort_order ?? 0) + 10;
}

/** What the owner most likely wants to know next, after a write. */
function stateNote(row: Row, publishedAt: string | null): string {
  const state = stateOf(row, publishedAt);
  if (state === "live") return "The website already shows this figure.";
  if (state === "changed") {
    return "Saved, not published: framestudio.co.ke still has the previous list. Publish to ship it.";
  }
  return "Draft: it is in the list but excluded, so publishing will not put it on the website. Set included: true when the figure is settled.";
}

export function registerPricingTools(server: McpServer) {
  server.registerTool(
    "framestudio_list_pricing",
    {
      title: "List Pricing",
      description: `The price list - what a website build, a bot, a payment integration or maintenance costs - with the live/changed/draft state of every card and when the list was last published. The website reads only the published snapshot, so "changed" means saved but not yet on the site.`,
      inputSchema: ListPricingSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (params) => {
      try {
        const db = getMainClient();
        const publishedAt = await latestPublishedAt(db);

        let query = db
          .from("pricing_items")
          .select("*")
          .eq("workspace_id", AUTH_USER_ID);

        if (params.category) query = query.eq("category", params.category);
        if (params.included !== undefined) query = query.eq("included", params.included);

        if (params.search) {
          // Commas and brackets are PostgREST `or` syntax, not search text.
          const needle = params.search.replace(/[(),]/g, " ").trim();
          if (needle) {
            query = query.or(
              `name.ilike.%${needle}%,summary.ilike.%${needle}%,category.ilike.%${needle}%,badge.ilike.%${needle}%`
            );
          }
        }

        const { data, error } = await query
          .order("sort_order", { ascending: true })
          .order("name", { ascending: true });
        if (error) throw error;

        const all = ((data ?? []) as Row[]).map((row) => ({
          ...toCamelCase(row),
          state: stateOf(row, publishedAt),
        }));

        const counts = {
          total: all.length,
          live: all.filter((row) => row.state === "live").length,
          changed: all.filter((row) => row.state === "changed").length,
          draft: all.filter((row) => row.state === "draft").length,
        };

        const filtered = params.state
          ? all.filter((row) => row.state === params.state)
          : all;
        const page = filtered.slice(params.offset, params.offset + params.limit);

        const note = publishedAt
          ? `Website updated ${publishedAt}.`
          : "Nothing has been published yet - the website has no prices from here.";

        if (!page.length) {
          return {
            content: [
              {
                type: "text",
                text: all.length
                  ? `_No price matches that filter._ ${counts.total} in the list (${counts.live} live, ${counts.changed} not published, ${counts.draft} draft). ${note}`
                  : `_No prices yet._ Add the first one with framestudio_create_pricing_item. ${note}`,
              },
            ],
          };
        }

        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  publishedAt,
                  summary: note,
                  counts,
                  showing: page.length,
                  items: page,
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (e) {
        return { content: [{ type: "text", text: handleError(e) }] };
      }
    }
  );

  server.registerTool(
    "framestudio_get_pricing_item",
    {
      title: "Get Pricing Item",
      description: `One price card in full: figures, period, features, the private note explaining the number, and whether the website currently shows it. Accepts a UUID or the exact name.`,
      inputSchema: GetPricingItemSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (params) => {
      try {
        const db = getMainClient();
        const row = await loadItem(db, params.item);
        const publishedAt = await latestPublishedAt(db);
        const item = { ...toCamelCase(row), state: stateOf(row, publishedAt) };

        return {
          content: [
            {
              type: "text",
              text: `${stateNote(row, publishedAt)}\n\n${JSON.stringify(item, null, 2)}`,
            },
          ],
        };
      } catch (e) {
        return { content: [{ type: "text", text: handleError(e) }] };
      }
    }
  );

  server.registerTool(
    "framestudio_create_pricing_item",
    {
      title: "Create Pricing Item",
      description: `Add a price to the list. Saved as a working row - nothing reaches the website until framestudio_publish_pricing is called. Use priceMode "custom" for a package quoted individually (it takes no figure), "from" for a floor, "range" for a low and a high.`,
      inputSchema: CreatePricingItemSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (params) => {
      try {
        const db = getMainClient();
        const shape = resolveShape(params.priceMode as Mode, params.amount, params.amountMax);
        const sortOrder = params.sortOrder ?? (await nextSortOrder(db));

        const { data, error } = await db
          .from("pricing_items")
          .insert({
            workspace_id: AUTH_USER_ID,
            // Explicit: the column defaults to auth.uid(), which is NULL behind
            // the secret key, and the table is `not null`.
            user_id: AUTH_USER_ID,
            category: params.category.trim(),
            name: params.name.trim(),
            summary: params.summary ?? "",
            price_mode: params.priceMode,
            amount: shape.amount,
            amount_max: shape.amountMax,
            period: params.period,
            price_note: params.priceNote ?? "",
            features: featuresOf(params.features),
            badge: params.badge ?? "",
            cta_label: params.ctaLabel?.trim() || "Get started",
            featured: params.featured ?? false,
            included: params.included ?? true,
            sort_order: sortOrder,
            internal_note: params.internalNote ?? "",
          })
          .select("*")
          .single();
        if (error) throw error;

        const publishedAt = await latestPublishedAt(db);
        const row = data as Row;

        return {
          content: [
            {
              type: "text",
              text: `Added "${row.name}" to ${row.category}. ${stateNote(row, publishedAt)}\n\n${JSON.stringify(toCamelCase(row), null, 2)}`,
            },
          ],
        };
      } catch (e) {
        return { content: [{ type: "text", text: handleError(e) }] };
      }
    }
  );

  server.registerTool(
    "framestudio_update_pricing_item",
    {
      title: "Update Pricing Item",
      description: `Change one price card. Only pass what changes. Switching priceMode to "custom" clears the figures; switching to "range" needs both amount and amountMax. Editing never changes what the website shows - publish for that.`,
      inputSchema: UpdatePricingItemSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (params) => {
      try {
        const db = getMainClient();
        const current = await loadItem(db, params.item);

        const patch: Record<string, unknown> = {};

        if (params.category !== undefined) patch.category = params.category.trim();
        if (params.name !== undefined) patch.name = params.name.trim();
        if (params.summary !== undefined) patch.summary = params.summary;
        if (params.period !== undefined) patch.period = params.period;
        if (params.priceNote !== undefined) patch.price_note = params.priceNote;
        if (params.features !== undefined) patch.features = featuresOf(params.features);
        if (params.badge !== undefined) patch.badge = params.badge;
        if (params.ctaLabel !== undefined) {
          patch.cta_label = params.ctaLabel.trim() || "Get started";
        }
        if (params.featured !== undefined) patch.featured = params.featured;
        if (params.included !== undefined) patch.included = params.included;
        if (params.sortOrder !== undefined) patch.sort_order = params.sortOrder;
        if (params.internalNote !== undefined) patch.internal_note = params.internalNote;

        // The figure and the mode move together: `pricing_amount_shape` refuses
        // a mode whose figures disagree with it, so recompute the pair whenever
        // either side was touched.
        const touchesFigure =
          params.priceMode !== undefined ||
          params.amount !== undefined ||
          params.amountMax !== undefined;

        if (touchesFigure) {
          const mode = (params.priceMode ?? current.price_mode) as Mode;
          const shape = resolveShape(
            mode,
            params.amount !== undefined ? params.amount : current.amount,
            params.amountMax !== undefined ? params.amountMax : current.amount_max
          );
          patch.price_mode = mode;
          patch.amount = shape.amount;
          patch.amount_max = shape.amountMax;
        }

        if (Object.keys(patch).length === 0) {
          throw new Error("Nothing to change - pass at least one field.");
        }

        const { data, error } = await db
          .from("pricing_items")
          .update(patch)
          .eq("workspace_id", AUTH_USER_ID)
          .eq("id", current.id as string)
          .select("*")
          .single();
        if (error) throw error;

        const publishedAt = await latestPublishedAt(db);
        const row = data as Row;

        return {
          content: [
            {
              type: "text",
              text: `Updated "${row.name}". ${stateNote(row, publishedAt)}\n\n${JSON.stringify(toCamelCase(row), null, 2)}`,
            },
          ],
        };
      } catch (e) {
        return { content: [{ type: "text", text: handleError(e) }] };
      }
    }
  );

  server.registerTool(
    "framestudio_delete_pricing_item",
    {
      title: "Delete Pricing Item",
      description: `Remove a price permanently. There is no archive column, so this is not reversible. The published snapshot is untouched - the website keeps showing the card until the next publish, which is why deleting a price that is still being offered needs a publish to take effect.`,
      inputSchema: DeletePricingItemSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (params) => {
      try {
        const db = getMainClient();
        const row = await loadItem(db, params.item);
        const publishedAt = await latestPublishedAt(db);

        const { error } = await db
          .from("pricing_items")
          .delete()
          .eq("workspace_id", AUTH_USER_ID)
          .eq("id", row.id as string);
        if (error) throw error;

        const wasLive = stateOf(row, publishedAt) === "live";

        return {
          content: [
            {
              type: "text",
              text: wasLive
                ? `Deleted "${row.name}". The website still shows it until the next publish - publish to remove it from the price list.`
                : `Deleted "${row.name}". It was never on the website, so nothing changed there.`,
            },
          ],
        };
      } catch (e) {
        return { content: [{ type: "text", text: handleError(e) }] };
      }
    }
  );

  server.registerTool(
    "framestudio_publish_pricing",
    {
      title: "Publish Pricing",
      description: `Ship the current list to the website. Writes a snapshot that framestudio.co.ke reads; draft cards (included: false) stay out. This is the only pricing tool whose effect a customer sees, it cannot be undone in place, and publishing again with the previous figures is how you revert. Needs the owner JWT configured (SUPABASE_JWT_SECRET), because the database re-checks who is publishing.`,
      inputSchema: PublishPricingSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async () => {
      try {
        // Must act as the owner: publish_pricing() re-checks team_can(), which
        // reads auth.uid(). The secret key has no JWT, and no workspace either.
        const ownerDb = getOwnerClient(AUTH_USER_ID);
        const { data, error } = await ownerDb.rpc("publish_pricing");
        if (error) throw error;

        const payload = (data ?? {}) as {
          published_at?: string;
          categories?: { name: string; items: unknown[] }[];
        };
        const categories = payload.categories ?? [];
        const items = categories.reduce((n, c) => n + (c.items?.length ?? 0), 0);

        const lead = items
          ? `Published ${items} price${items === 1 ? "" : "s"} across ${categories.length} list${categories.length === 1 ? "" : "s"} (${categories.map((c) => c.name).join(", ")}). framestudio.co.ke now reads this list.`
          : "Published an EMPTY list. Nothing is in the price list, so the website's pricing section will offer a conversation instead of figures. Set included: true on the cards that should be shown, then publish again.";

        return {
          content: [
            {
              type: "text",
              text: `${lead}\n\nPublished at ${payload.published_at ?? "unknown"}.\n\n${JSON.stringify(categories, null, 2)}`,
            },
          ],
        };
      } catch (e) {
        return { content: [{ type: "text", text: handleError(e) }] };
      }
    }
  );

  server.registerTool(
    "framestudio_get_published_pricing",
    {
      title: "Get Published Pricing",
      description: `Exactly what the website shows right now - the last published snapshot, with the figures already formatted the way the site prints them, and the private internal notes stripped out. Use this to answer "what does the site say a website costs" without guessing from the working list.`,
      inputSchema: GetPublishedPricingSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      try {
        const db = getMainClient();
        const { data, error } = await db.rpc("get_public_pricing");
        if (error) throw error;

        if (!data) {
          return {
            content: [
              {
                type: "text",
                text: "_Nothing published yet._ The website has no prices from here until framestudio_publish_pricing is called.",
              },
            ],
          };
        }

        return {
          content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
        };
      } catch (e) {
        return { content: [{ type: "text", text: handleError(e) }] };
      }
    }
  );
}
