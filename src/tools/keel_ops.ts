import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { getKeelClient, getKeelAdminToken } from "../supabase.js";
import {
  ListKeelActivitySchema,
  ListSubscriptionPaymentsSchema,
  RecordSubscriptionPaymentSchema,
  UnlockShopSchema,
  ListFeatureVisibilitySchema,
  UpdateFeatureVisibilitySchema,
} from "../schemas.js";
import { toCamelCase, toSnakeCase, handleError } from "../utils.js";

export function registerKeelOpsTools(server: McpServer) {
  server.registerTool(
    "framestudio_list_keel_activity",
    {
      title: "List Keel Activity",
      description:
        "List the Keel admin activity feed (renewals, payments, locks, expiries). Filters: action, shop name.",
      inputSchema: ListKeelActivitySchema.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (params) => {
      try {
        const db = getKeelClient();
        const token = getKeelAdminToken();
        const { data, error } = await db.rpc("admin_list_keel_activity", { p_token: token });
        if (error) throw error;
        let rows = toCamelCase(data || []);
        if (params.action) rows = rows.filter((r: { action?: string }) => r.action === params.action);
        if (params.shop) {
          const q = params.shop.toLowerCase();
          rows = rows.filter((r: { shop?: string }) => (r.shop || "").toLowerCase().includes(q));
        }
        rows = rows.slice(0, params.limit);
        return { content: [{ type: "text", text: JSON.stringify(rows, null, 2) }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_list_subscription_payments",
    {
      title: "List Subscription Payments",
      description:
        "List Keel subscription payments (shop, amount, plan, months, method). Filters: shopName, plan.",
      inputSchema: ListSubscriptionPaymentsSchema.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (params) => {
      try {
        const db = getKeelClient();
        const token = getKeelAdminToken();
        const { data, error } = await db.rpc("admin_list_subscription_payments", { p_token: token });
        if (error) throw error;
        let rows = toCamelCase(data || []);
        if (params.shopName) {
          const q = params.shopName.toLowerCase();
          rows = rows.filter((r: { shopName?: string }) => (r.shopName || "").toLowerCase().includes(q));
        }
        if (params.plan) rows = rows.filter((r: { plan?: string }) => r.plan === params.plan);
        rows = rows.slice(0, params.limit);
        return { content: [{ type: "text", text: JSON.stringify(rows, null, 2) }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_record_subscription_payment",
    {
      title: "Record Subscription Payment",
      description:
        "Record a manual subscription payment (cash/bank/M-Pesa received outside the auto-renew flow).",
      inputSchema: RecordSubscriptionPaymentSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async (params) => {
      try {
        const db = getKeelClient();
        const token = getKeelAdminToken();
        const { data, error } = await db.rpc("admin_record_subscription_payment", {
          p_token: token,
          p_shop_id: params.shopId,
          p_shop_name: params.shopName,
          p_amount: params.amount,
          p_plan: params.plan,
          p_months: params.months,
          p_paid_at: params.paidAt ?? new Date().toISOString(),
          p_method: params.method,
          p_notes: params.notes,
        });
        if (error) throw error;
        const record = toCamelCase(data?.[0] ?? null);
        return { content: [{ type: "text", text: `Payment recorded:\n${JSON.stringify(record, null, 2)}` }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_unlock_shop",
    {
      title: "Unlock Shop",
      description: "Unlock a locked shop (clears locked_at, logs an admin activity entry).",
      inputSchema: UnlockShopSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (params) => {
      try {
        const db = getKeelClient();
        const token = getKeelAdminToken();
        const now = new Date().toISOString();
        const { error } = await db.rpc("admin_update_shop", {
          p_token: token,
          p_shop_id: params.shopId,
          p_clear_locked_at: true,
        });
        if (error) throw error;
        let shopName: string = params.shopId;
        const { data: shops } = await db.rpc("admin_list_keel_shops", { p_token: token });
        const match = (shops || []).find((s: { id: string }) => s.id === params.shopId);
        if (match?.name) shopName = match.name;
        await db.rpc("admin_log_activity", {
          p_token: token,
          p_action: "renewal",
          p_shop: shopName,
          p_detail: "Unlocked by admin",
          p_timestamp: now,
        });
        return { content: [{ type: "text", text: `Shop ${shopName} unlocked.` }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_list_feature_visibility",
    {
      title: "List Feature Visibility",
      description:
        "List Keel per-feature visibility flags (key, onPricing, onNav, locked, lockedReason) that drive the pricing page and sidebar.",
      inputSchema: ListFeatureVisibilitySchema.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async () => {
      try {
        const db = getKeelClient();
        const { data, error } = await db.from("feature_visibility").select("*").order("sort_order", { ascending: true });
        if (error) throw error;
        return { content: [{ type: "text", text: JSON.stringify(toCamelCase(data || []), null, 2) }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_update_feature_visibility",
    {
      title: "Update Feature Visibility",
      description:
        "Show/hide/lock a Keel feature (pricing page + sidebar) without a code change. Note: turning ON something the Keel app withholds won't surface it — this can only remove more.",
      inputSchema: UpdateFeatureVisibilitySchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (params) => {
      try {
        const db = getKeelClient();
        const token = getKeelAdminToken();
        const { key, ...changes } = params;
        const { data: rows, error } = await db.rpc("admin_upsert_feature_visibility", {
          p_token: token,
          p_key: key,
          p_data: toSnakeCase(changes),
        });
        if (error) throw error;
        const record = toCamelCase(rows?.[0] ?? null);
        return { content: [{ type: "text", text: `Feature ${key} updated:\n${JSON.stringify(record, null, 2)}` }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );
}
