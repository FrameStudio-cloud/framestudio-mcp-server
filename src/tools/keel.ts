import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { z } from "zod";
import { getKeelClient, getKeelAdminToken } from "../supabase.js";
import {
  ListKeelShopsSchema,
  RenewShopSchema,
  LockShopSchema,
  UnlockShopSchema,
  SetShopPlanSchema,
  RecordSubscriptionPaymentSchema,
  ListKeelActivitySchema,
  ListSubscriptionPaymentsSchema,
  GetShopActivitySchema,
  ListChatConfigsSchema,
  PlatformFeeSummarySchema,
  PlatformUsageStatsSchema,
  ListFeedbackSchema,
  DismissalCountsSchema,
  ListFeatureVisibilitySchema,
  UpdateFeatureVisibilitySchema,
} from "../schemas.js";
import { toCamelCase, toSnakeCase } from "../utils.js";
import { monthlyPrice } from "../lib/plans.js";
import { registerDomain } from "../lib/actions.js";

/**
 * Keel, from the operator's side: the shops, what they are paying, what the
 * platform is earning, and the flags that shape the app.
 *
 * Keel is a separate Supabase project. Its admin RPCs take a token
 * (`KEEL_DOCS_ADMIN_TOKEN`) that this server holds in `process.env` and never
 * exposes; plain table reads use the Keel anon key.
 *
 * What shops *read* - announcements, help videos, docs - is
 * `framestudio_keel_content`, because that is a different job and a different
 * audience.
 */

function keelTimestamp(): string {
  return new Date().toISOString();
}

async function shopNameFor(
  db: ReturnType<typeof getKeelClient>,
  token: string,
  shopId: string
): Promise<{ name: string; plan: string }> {
  const { data } = await db.rpc("admin_list_keel_shops", { p_token: token });
  const match = (data ?? []).find((s: { id: string }) => s.id === shopId);
  return { name: match?.name ?? shopId, plan: match?.plan ?? "starter" };
}

export function registerKeelTools(server: McpServer) {
  registerDomain(server, {
    name: "framestudio_keel",
    title: "Keel (operator)",
    description: `The Keel POS business: shops, subscriptions, platform fees, usage, and the flags that shape the app. Renewing clears any lock and can record the matching payment; the payment amount defaults to the prorated plan price from lib/plans.ts, which mirrors the dashboard. What shops read (announcements, videos, docs) is framestudio_keel_content.`,
    actions: {
      shops: {
        summary: "Every shop with plan, status and subscription dates",
        schema: ListKeelShopsSchema,
        run: async (params) => {
          const p = params as z.infer<typeof ListKeelShopsSchema>;
          const db = getKeelClient();
          const { data, error } = await db.rpc("admin_list_keel_shops", { p_token: getKeelAdminToken() });
          if (error) throw error;
          const shops = toCamelCase(data || []);
          return {
            content: [{ type: "text", text: JSON.stringify(shops.slice(p.offset, p.offset + p.limit), null, 2) }],
          };
        },
      },

      renew: {
        summary: "Extend a subscription by N days; optionally record the payment",
        schema: RenewShopSchema,
        run: async (params) => {
          const p = params as z.infer<typeof RenewShopSchema>;
          const db = getKeelClient();
          const token = getKeelAdminToken();
          const now = keelTimestamp();
          const expiresAt = new Date(Date.now() + p.days * 86400000).toISOString();

          // Clearing the lock is dashboard parity: an expired shop stays locked
          // even with a fresh subscription otherwise.
          const { error: shopErr } = await db.rpc("admin_update_shop", {
            p_token: token,
            p_shop_id: p.shopId,
            p_subscription_expires_at: expiresAt,
            p_clear_locked_at: true,
            p_last_renewed_at: now,
          });
          if (shopErr) throw shopErr;

          const { name: shopName, plan: shopPlan } = await shopNameFor(db, token, p.shopId);

          await db.rpc("admin_log_activity", {
            p_token: token,
            p_action: "renewal",
            p_shop: shopName,
            p_detail: `Renewed for ${p.days} days`,
            p_timestamp: now,
          });

          let paymentNote = "";
          if (p.recordPayment) {
            const amount = p.amount ?? Math.round((monthlyPrice(shopPlan) / 30) * p.days);
            if (amount > 0) {
              const months = Math.max(1, Math.round(p.days / 30));
              const { error: payErr } = await db.rpc("admin_record_subscription_payment", {
                p_token: token,
                p_shop_id: p.shopId,
                p_shop_name: shopName,
                p_amount: amount,
                p_plan: shopPlan,
                p_months: months,
                p_paid_at: now,
                p_method: p.method,
                p_notes: `${p.days}-day renewal`,
              });
              if (payErr) throw payErr;
              paymentNote = ` Payment of KES ${amount.toLocaleString()} recorded (${p.method}).`;
            } else {
              paymentNote = ` No payment recorded: the ${shopPlan} plan is free.`;
            }
          }

          return {
            content: [
              { type: "text", text: `Shop ${shopName} renewed for ${p.days} days. Expires: ${expiresAt}.${paymentNote}` },
            ],
          };
        },
      },

      lock: {
        summary: "Lock a shop (sets locked_at, logs the activity)",
        schema: LockShopSchema,
        run: async (params) => {
          const p = params as z.infer<typeof LockShopSchema>;
          const db = getKeelClient();
          const token = getKeelAdminToken();
          const now = keelTimestamp();
          const { error } = await db.rpc("admin_update_shop", {
            p_token: token,
            p_shop_id: p.shopId,
            p_locked_at: now,
          });
          if (error) throw error;
          const { name: shopName } = await shopNameFor(db, token, p.shopId);
          await db.rpc("admin_log_activity", {
            p_token: token,
            p_action: "expiry",
            p_shop: shopName,
            p_detail: "Locked by admin",
            p_timestamp: now,
          });
          return { content: [{ type: "text", text: `Shop ${shopName} locked.` }] };
        },
      },

      unlock: {
        summary: "Unlock a shop (clears locked_at, logs the activity)",
        schema: UnlockShopSchema,
        run: async (params) => {
          const p = params as z.infer<typeof UnlockShopSchema>;
          const db = getKeelClient();
          const token = getKeelAdminToken();
          const { error } = await db.rpc("admin_update_shop", {
            p_token: token,
            p_shop_id: p.shopId,
            p_clear_locked_at: true,
          });
          if (error) throw error;
          const { name: shopName } = await shopNameFor(db, token, p.shopId);
          await db.rpc("admin_log_activity", {
            p_token: token,
            p_action: "renewal",
            p_shop: shopName,
            p_detail: "Unlocked by admin",
            p_timestamp: keelTimestamp(),
          });
          return { content: [{ type: "text", text: `Shop ${shopName} unlocked.` }] };
        },
      },

      plan: {
        summary: "Change a shop's plan (free / starter / beta / pro)",
        schema: SetShopPlanSchema,
        run: async (params) => {
          const p = params as z.infer<typeof SetShopPlanSchema>;
          const db = getKeelClient();
          const token = getKeelAdminToken();
          const { error } = await db.rpc("admin_set_shop_plan", {
            p_token: token,
            p_shop_id: p.shopId,
            p_plan: p.plan,
          });
          if (error) throw error;
          await db.rpc("admin_log_activity", {
            p_token: token,
            p_action: "subscription",
            p_shop: p.shopId,
            p_detail: `Plan changed to ${p.plan}`,
            p_timestamp: keelTimestamp(),
          });
          return { content: [{ type: "text", text: `Shop ${p.shopId} plan set to ${p.plan}.` }] };
        },
      },

      payment: {
        summary: "Record a subscription payment received outside auto-renew",
        schema: RecordSubscriptionPaymentSchema,
        run: async (params) => {
          const p = params as z.infer<typeof RecordSubscriptionPaymentSchema>;
          const db = getKeelClient();
          const { data, error } = await db.rpc("admin_record_subscription_payment", {
            p_token: getKeelAdminToken(),
            p_shop_id: p.shopId,
            p_shop_name: p.shopName,
            p_amount: p.amount,
            p_plan: p.plan,
            p_months: p.months,
            p_paid_at: p.paidAt ?? new Date().toISOString(),
            p_method: p.method,
            p_notes: p.notes,
          });
          if (error) throw error;
          await db.rpc("admin_log_activity", {
            p_token: getKeelAdminToken(),
            p_action: "payment",
            p_shop: p.shopName,
            p_detail: `Subscription payment KES ${p.amount.toLocaleString()} (${p.method})`,
            p_timestamp: keelTimestamp(),
          });
          return {
            content: [{ type: "text", text: `Payment recorded:\n${JSON.stringify(toCamelCase(data?.[0] ?? null), null, 2)}` }],
          };
        },
      },

      activity: {
        summary: "The admin activity feed (renewals, payments, locks, expiries)",
        schema: ListKeelActivitySchema,
        run: async (params) => {
          const p = params as z.infer<typeof ListKeelActivitySchema>;
          const { data, error } = await getKeelClient().rpc("admin_list_keel_activity", {
            p_token: getKeelAdminToken(),
          });
          if (error) throw error;
          let rows = toCamelCase(data || []);
          if (p.action) rows = rows.filter((r: { action?: string }) => r.action === p.action);
          if (p.shop) {
            const q = p.shop.toLowerCase();
            rows = rows.filter((r: { shop?: string }) => (r.shop || "").toLowerCase().includes(q));
          }
          return { content: [{ type: "text", text: JSON.stringify(rows.slice(0, p.limit), null, 2) }] };
        },
      },

      payments: {
        summary: "Subscription payments: shop, amount, plan, months, method",
        schema: ListSubscriptionPaymentsSchema,
        run: async (params) => {
          const p = params as z.infer<typeof ListSubscriptionPaymentsSchema>;
          const { data, error } = await getKeelClient().rpc("admin_list_subscription_payments", {
            p_token: getKeelAdminToken(),
          });
          if (error) throw error;
          let rows = toCamelCase(data || []);
          if (p.shopName) {
            const q = p.shopName.toLowerCase();
            rows = rows.filter((r: { shopName?: string }) => (r.shopName || "").toLowerCase().includes(q));
          }
          if (p.plan) rows = rows.filter((r: { plan?: string }) => r.plan === p.plan);
          return { content: [{ type: "text", text: JSON.stringify(rows.slice(0, p.limit), null, 2) }] };
        },
      },

      shopActivity: {
        summary: "Per-shop sales/expense activity (the has-data filter)",
        schema: GetShopActivitySchema,
        run: async (params) => {
          const p = params as z.infer<typeof GetShopActivitySchema>;
          const { data, error } = await getKeelClient().rpc("admin_shop_activity_summary", {
            p_token: getKeelAdminToken(),
          });
          if (error) throw error;
          const rows = toCamelCase(data || []);
          if (p.shopId) {
            const match = rows.find((r: { shopId?: string }) => r.shopId === p.shopId);
            if (!match) throw new Error(`No activity for shop ${p.shopId}.`);
            return { content: [{ type: "text", text: JSON.stringify(match, null, 2) }] };
          }
          const map: Record<string, unknown> = {};
          rows.forEach((r: { shopId?: string }) => {
            if (r.shopId) map[r.shopId] = r;
          });
          return { content: [{ type: "text", text: JSON.stringify(map, null, 2) }] };
        },
      },

      chat: {
        summary: "AI-bot status per shop (pro-until, plan tier, key present)",
        schema: ListChatConfigsSchema,
        run: async () => {
          const { data, error } = await getKeelClient().rpc("admin_list_chat_configs", {
            p_token: getKeelAdminToken(),
          });
          if (error) throw error;
          const rows = (data || []).map(
            (c: { shop_id: string; pro_until?: string; groq_api_key?: string; plan_tier?: string }) => ({
              shopId: c.shop_id,
              proUntil: c.pro_until ?? null,
              planTier: c.plan_tier || "free",
              hasGroqKey: !!c.groq_api_key,
            })
          );
          return { content: [{ type: "text", text: JSON.stringify(rows, null, 2) }] };
        },
      },

      fees: {
        summary: "The 1.5% platform fee: totals, per-day, recent",
        schema: PlatformFeeSummarySchema,
        run: async (params) => {
          const p = params as z.infer<typeof PlatformFeeSummarySchema>;
          const { data, error } = await getKeelClient().rpc("admin_platform_fee_summary", {
            p_token: getKeelAdminToken(),
            p_days: p.days,
          });
          if (error) throw error;
          // An unauthorised token answers ok:false rather than erroring.
          if (!data?.ok) throw new Error("Fee summary unavailable (unauthorized or empty)");
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    count: data.count,
                    totalKobo: data.total_kobo,
                    last30dKobo: data.last_30d_kobo,
                    byDay: (data.by_day || []).map(
                      (d: { date: string; total_kobo: number; count: number }) => ({
                        date: d.date,
                        totalKobo: d.total_kobo,
                        count: d.count,
                      })
                    ),
                    recent: toCamelCase(data.recent || []),
                  },
                  null,
                  2
                ),
              },
            ],
          };
        },
      },

      usage: {
        summary: "Platform-wide usage stats",
        schema: PlatformUsageStatsSchema,
        run: async () => {
          const { data, error } = await getKeelClient().rpc("admin_platform_usage_stats", {
            p_token: getKeelAdminToken(),
          });
          if (error) throw error;
          return { content: [{ type: "text", text: JSON.stringify(toCamelCase(data), null, 2) }] };
        },
      },

      feedback: {
        summary: "Shop-owner feedback across assistant and doc votes",
        schema: ListFeedbackSchema,
        run: async () => {
          const { data, error } = await getKeelClient().rpc("admin_list_feedback", {
            p_token: getKeelAdminToken(),
          });
          if (error) throw error;
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    summary: toCamelCase(data?.summary || []),
                    comments: toCamelCase(data?.comments || []),
                  },
                  null,
                  2
                ),
              },
            ],
          };
        },
      },

      dismissals: {
        summary: "How many shop owners dismissed each announcement",
        schema: DismissalCountsSchema,
        run: async (params) => {
          const p = params as z.infer<typeof DismissalCountsSchema>;
          const db = getKeelClient();
          const token = getKeelAdminToken();
          let ids = p.announcementIds;
          if (!ids) {
            const { data: ann, error: annErr } = await db.from("announcements").select("id");
            if (annErr) throw annErr;
            ids = (ann || []).map((a: { id: string }) => a.id);
          }
          if (!ids.length) return { content: [{ type: "text", text: "{}" }] };
          const { data, error } = await db.rpc("admin_announcement_dismissal_counts", {
            p_token: token,
            p_announcement_ids: ids,
          });
          if (error) throw error;
          const counts: Record<string, number> = {};
          (data || []).forEach((d: { announcement_id: string; dismissal_count: number }) => {
            counts[d.announcement_id] = Number(d.dismissal_count);
          });
          return { content: [{ type: "text", text: JSON.stringify(counts, null, 2) }] };
        },
      },

      features: {
        summary: "Per-feature visibility flags (pricing page + sidebar)",
        schema: ListFeatureVisibilitySchema,
        run: async () => {
          const { data, error } = await getKeelClient()
            .from("feature_visibility")
            .select("*")
            .order("sort_order", { ascending: true });
          if (error) throw error;
          return { content: [{ type: "text", text: JSON.stringify(toCamelCase(data || []), null, 2) }] };
        },
      },

      feature: {
        summary: "Show/hide/lock one feature without a code change",
        schema: UpdateFeatureVisibilitySchema,
        run: async (params) => {
          const p = params as z.infer<typeof UpdateFeatureVisibilitySchema>;
          const { key, ...changes } = p;
          const { data, error } = await getKeelClient().rpc("admin_upsert_feature_visibility", {
            p_token: getKeelAdminToken(),
            p_key: key,
            p_data: toSnakeCase(changes),
          });
          if (error) throw error;
          return {
            content: [
              {
                type: "text",
                text: `Feature ${key} updated:\n${JSON.stringify(toCamelCase(data?.[0] ?? null), null, 2)}`,
              },
            ],
          };
        },
      },
    },
  });
}
