import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { z } from "zod";
import { getActorClient, getDb, type Db } from "../supabase.js";
import {
  CreatePricingItemSchema,
  UpdatePricingItemSchema,
  DeletePricingItemSchema,
  PublishPricingSchema,
  GetPublishedPricingSchema,
} from "../schemas.js";
import { toCamelCase } from "../utils.js";
import { registerDomain } from "../lib/actions.js";

/**
 * Pricing - the price list the website quotes from.
 *
 * Two things make this domain different from every other one in the server:
 *
 *  1. **Editing is not publishing.** The rows here are the working list; a
 *     website reads a `pricing_publications` snapshot written by
 *     `publish_pricing()`. So an edit changes nothing a customer can see until
 *     `action: publish` runs, and the two must not be confused in a reply to
 *     the owner. Every item read back carries `state`: live, changed, or draft.
 *
 *  2. **Publishing needs a real identity.** `publish_pricing()` re-checks
 *     `team_can('pricing:publish')`, which reads `auth.uid()`, so it runs as the
 *     signed-in account (`getActorClient`).
 *
 * `pricing_amount_shape` is the real gate on what a price may look like: custom
 * carries no figure, range carries both, everything else carries one. The
 * helpers below reproduce it so the error names the fix rather than quoting a
 * constraint name at the owner.
 *
 * Reading is `framestudio_find type=price`; `action: published` answers the
 * different question "what does the website show right now".
 */

function figure(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Row = Record<string, unknown>;
type Mode = "fixed" | "from" | "range" | "custom";

async function latestPublishedAt(db: Db): Promise<string | null> {
  const { data, error } = await db
    .from("pricing_publications")
    .select("published_at")
    .order("published_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return (data?.published_at as string | undefined) ?? null;
}

/** Live / needs publish / draft, derived the way `lib/pricing.js` does. */
function stateOf(row: Row, publishedAt: string | null): "live" | "changed" | "draft" {
  if (row.included === false) return "draft";
  if (!publishedAt) return "changed";
  return Date.parse(String(row.updated_at ?? 0)) > Date.parse(publishedAt) ? "changed" : "live";
}

function featuresOf(input?: string[] | string): string[] {
  const lines = Array.isArray(input) ? input : String(input ?? "").split("\n");
  return lines
    .map((line) => line.replace(/^[-•*]\s*/, "").trim())
    .filter(Boolean)
    .slice(0, 16);
}

function resolveShape(mode: Mode, amount: unknown, amountMax: unknown): { amount: number | null; amountMax: number | null } {
  if (mode === "custom") return { amount: null, amountMax: null };
  const low = figure(amount);
  const high = figure(amountMax);
  if (low === null) {
    throw new Error(`priceMode "${mode}" needs an amount in KES. Pass priceMode "custom" if there is no figure yet.`);
  }
  if (mode === "range") {
    if (high === null) throw new Error('priceMode "range" needs amountMax as well as amount.');
    if (high < low) throw new Error("amountMax is lower than amount - the range reads backwards.");
    return { amount: low, amountMax: high };
  }
  return { amount: low, amountMax: null };
}

async function loadItem(db: Db, ref: string): Promise<Row> {
  const base = db.from("pricing_items").select("*");
  const { data, error } = UUID_RE.test(ref)
    ? await base.eq("id", ref).maybeSingle()
    : await base.ilike("name", ref).maybeSingle();
  if (error) throw error;
  if (!data) {
    throw new Error(`No pricing item matches "${ref}". List them with framestudio_find type=price.`);
  }
  return data as Row;
}

async function nextSortOrder(db: Db): Promise<number> {
  const { data, error } = await db
    .from("pricing_items")
    .select("sort_order")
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
  registerDomain(server, {
    name: "framestudio_price",
    title: "Price",
    description: `The price list a website build, a bot, a payment integration or maintenance costs. Editing changes the working list only; "publish" writes the snapshot framestudio.co.ke reads. "published" answers what the site shows right now. priceMode decides the figures: custom takes none, range takes both, anything else takes amount only.`,
    actions: {
      create: {
        summary: "Add a price card (saved to the working list, not the site)",
        schema: CreatePricingItemSchema,
        run: async (params) => {
          const p = params as z.infer<typeof CreatePricingItemSchema>;
          const db = await getDb();
          const shape = resolveShape(p.priceMode as Mode, p.amount, p.amountMax);
          const sortOrder = p.sortOrder ?? (await nextSortOrder(db));

          const { data, error } = await db
            .from("pricing_items")
            .insert({
              category: p.category.trim(),
              name: p.name.trim(),
              summary: p.summary ?? "",
              price_mode: p.priceMode,
              amount: shape.amount,
              amount_max: shape.amountMax,
              period: p.period,
              price_note: p.priceNote ?? "",
              features: featuresOf(p.features),
              badge: p.badge ?? "",
              cta_label: p.ctaLabel?.trim() || "Get started",
              featured: p.featured ?? false,
              included: p.included ?? true,
              sort_order: sortOrder,
              internal_note: p.internalNote ?? "",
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
        },
      },

      update: {
        summary: "Change one price card (never changes what the site shows)",
        schema: UpdatePricingItemSchema,
        run: async (params) => {
          const p = params as z.infer<typeof UpdatePricingItemSchema>;
          const db = await getDb();
          const current = await loadItem(db, p.item);

          const patch: Record<string, unknown> = {};
          if (p.category !== undefined) patch.category = p.category.trim();
          if (p.name !== undefined) patch.name = p.name.trim();
          if (p.summary !== undefined) patch.summary = p.summary;
          if (p.period !== undefined) patch.period = p.period;
          if (p.priceNote !== undefined) patch.price_note = p.priceNote;
          if (p.features !== undefined) patch.features = featuresOf(p.features);
          if (p.badge !== undefined) patch.badge = p.badge;
          if (p.ctaLabel !== undefined) patch.cta_label = p.ctaLabel.trim() || "Get started";
          if (p.featured !== undefined) patch.featured = p.featured;
          if (p.included !== undefined) patch.included = p.included;
          if (p.sortOrder !== undefined) patch.sort_order = p.sortOrder;
          if (p.internalNote !== undefined) patch.internal_note = p.internalNote;

          const touchesFigure =
            p.priceMode !== undefined || p.amount !== undefined || p.amountMax !== undefined;
          if (touchesFigure) {
            const mode = (p.priceMode ?? current.price_mode) as Mode;
            const shape = resolveShape(
              mode,
              p.amount !== undefined ? p.amount : current.amount,
              p.amountMax !== undefined ? p.amountMax : current.amount_max
            );
            patch.price_mode = mode;
            patch.amount = shape.amount;
            patch.amount_max = shape.amountMax;
          }

          if (Object.keys(patch).length === 0) throw new Error("Nothing to change - pass at least one field.");

          const { data, error } = await db
            .from("pricing_items")
            .update(patch)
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
        },
      },

      delete: {
        summary: "Remove a price permanently (the published list keeps it until you publish)",
        schema: DeletePricingItemSchema,
        run: async (params) => {
          const p = params as z.infer<typeof DeletePricingItemSchema>;
          const db = await getDb();
          const row = await loadItem(db, p.item);
          const publishedAt = await latestPublishedAt(db);

          const { error } = await db.from("pricing_items").delete().eq("id", row.id as string);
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
        },
      },

      publish: {
        summary: "Ship the current list to the website (drafts stay out)",
        schema: PublishPricingSchema,
        run: async () => {
          const ownerDb = await getActorClient();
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
        },
      },

      published: {
        summary: "What the website shows right now (the last snapshot)",
        schema: GetPublishedPricingSchema,
        run: async () => {
          const db = await getDb();
          const { data, error } = await db.rpc("get_public_pricing");
          if (error) throw error;

          if (!data) {
            return {
              content: [
                {
                  type: "text",
                  text: "_Nothing published yet._ The website has no prices from here until publish runs.",
                },
              ],
            };
          }
          return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
        },
      },
    },
  });
}
