import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { getKeelClient, getKeelAdminToken } from "../supabase.js";
import {
  ListKeelShopsSchema,
  RenewShopSchema,
  LockShopSchema,
  SetShopPlanSchema,
} from "../schemas.js";
import { toCamelCase, handleError } from "../utils.js";
import { monthlyPrice } from "../lib/plans.js";

function keelTimestamp(): string {
  return new Date().toISOString();
}

export function registerKeelTools(server: McpServer) {
  server.registerTool(
    "framestudio_list_keel_shops",
    {
      title: "List Keel Shops",
      description: "List all Keel POS shops with status, plan, and subscription info.",
      inputSchema: ListKeelShopsSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (params) => {
      try {
        const db = getKeelClient();
        const token = getKeelAdminToken();
        const { data, error } = await db.rpc("admin_list_keel_shops", { p_token: token });
        if (error) throw error;
        const shops = toCamelCase(data || []);
        const sliced = shops.slice(params.offset, params.offset + params.limit);
        return { content: [{ type: "text", text: JSON.stringify(sliced, null, 2) }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_renew_shop",
    {
      title: "Renew Shop Subscription",
      description:
        "Extend a shop's subscription by N days. Opt-in recordPayment also logs a subscription payment (dashboard parity: the UI records one on every renew).",
      inputSchema: RenewShopSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async (params) => {
      try {
        const db = getKeelClient();
        const token = getKeelAdminToken();
        const now = keelTimestamp();
        const expiresAt = new Date(Date.now() + params.days * 86400000).toISOString();
        // Dashboard parity: clear any lock on renew, otherwise an expired shop
        // stays locked even with a fresh subscription.
        const { error: shopErr } = await db.rpc("admin_update_shop", {
          p_token: token,
          p_shop_id: params.shopId,
          p_subscription_expires_at: expiresAt,
          p_clear_locked_at: true,
          p_last_renewed_at: now,
        });
        if (shopErr) throw shopErr;
        // Resolve the shop name + plan for the activity feed (dashboard logs names, not IDs).
        let shopName: string = params.shopId;
        let shopPlan = "starter";
        const { data: shops } = await db.rpc("admin_list_keel_shops", { p_token: token });
        const match = (shops || []).find((s: { id: string }) => s.id === params.shopId);
        if (match?.name) shopName = match.name;
        if (match?.plan) shopPlan = match.plan;
        await db.rpc("admin_log_activity", {
          p_token: token,
          p_action: "renewal",
          p_shop: shopName,
          p_detail: `Renewed for ${params.days} days`,
          p_timestamp: now,
        });
        let paymentNote = "";
        if (params.recordPayment) {
          // One source of truth: lib/plans.ts mirrors the dashboard's
          // PLAN_MONTHLY_PRICES. The old local copy said pro = 2000 while the
          // dashboard said 1000, so a renewal recorded from here overcharged.
          const amount = params.amount ?? Math.round((monthlyPrice(shopPlan) / 30) * params.days);
          if (amount > 0) {
            const months = Math.max(1, Math.round(params.days / 30));
            const { error: payErr } = await db.rpc("admin_record_subscription_payment", {
              p_token: token,
              p_shop_id: params.shopId,
              p_shop_name: shopName,
              p_amount: amount,
              p_plan: shopPlan,
              p_months: months,
              p_paid_at: now,
              p_method: params.method,
              p_notes: `${params.days}-day renewal`,
            });
            if (payErr) throw payErr;
            paymentNote = ` Payment of KES ${amount.toLocaleString()} recorded (${params.method}).`;
          }
        }
        return { content: [{ type: "text", text: `Shop ${shopName} renewed for ${params.days} days. Expires: ${expiresAt}.${paymentNote}` }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_lock_shop",
    {
      title: "Lock Shop",
      description: "Lock a shop (set locked_at timestamp).",
      inputSchema: LockShopSchema,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    },
    async (params) => {
      try {
        const db = getKeelClient();
        const token = getKeelAdminToken();
        const now = keelTimestamp();
        const { error } = await db.rpc("admin_update_shop", {
          p_token: token,
          p_shop_id: params.shopId,
          p_locked_at: now,
        });
        if (error) throw error;
        let shopName: string = params.shopId;
        const { data: shops } = await db.rpc("admin_list_keel_shops", { p_token: token });
        const match = (shops || []).find((s: { id: string }) => s.id === params.shopId);
        if (match?.name) shopName = match.name;
        await db.rpc("admin_log_activity", {
          p_token: token,
          p_action: "expiry",
          p_shop: shopName,
          p_detail: "Locked by admin",
          p_timestamp: now,
        });
        return { content: [{ type: "text", text: `Shop ${shopName} locked.` }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_set_shop_plan",
    {
      title: "Set Shop Plan",
      description: "Change a shop's subscription plan (free/starter/beta/pro).",
      inputSchema: SetShopPlanSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (params) => {
      try {
        const db = getKeelClient();
        const token = getKeelAdminToken();
        const now = keelTimestamp();
        const { error } = await db.rpc("admin_set_shop_plan", {
          p_token: token,
          p_shop_id: params.shopId,
          p_plan: params.plan,
        });
        if (error) throw error;
        await db.rpc("admin_log_activity", {
          p_token: token,
          p_action: "subscription",
          p_shop: params.shopId,
          p_detail: `Plan changed to ${params.plan}`,
          p_timestamp: now,
        });
        return { content: [{ type: "text", text: `Shop ${params.shopId} plan set to ${params.plan}.` }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );
}
