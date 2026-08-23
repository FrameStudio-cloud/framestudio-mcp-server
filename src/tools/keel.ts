import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { getKeelClient, getKeelAdminToken } from "../supabase.js";
import {
  ListKeelShopsSchema,
  RenewShopSchema,
  LockShopSchema,
  SetShopPlanSchema,
} from "../schemas.js";
import { toCamelCase, handleError } from "../utils.js";

function keelTimestamp(): string {
  return new Date().toISOString();
}

export function registerKeelTools(server: McpServer) {
  server.registerTool(
    "framestudio_list_keel_shops",
    {
      title: "List Keel Shops",
      description: "List all Keel POS shops with status, plan, and subscription info.",
      inputSchema: ListKeelShopsSchema.shape,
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
      description: "Extend a shop's subscription by N days.",
      inputSchema: RenewShopSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async (params) => {
      try {
        const db = getKeelClient();
        const token = getKeelAdminToken();
        const now = keelTimestamp();
        const expiresAt = new Date(Date.now() + params.days * 86400000).toISOString();
        const { error: shopErr } = await db.rpc("admin_update_shop", {
          p_token: token,
          p_shop_id: params.shopId,
          p_subscription_expires_at: expiresAt,
          p_last_renewed_at: now,
        });
        if (shopErr) throw shopErr;
        await db.rpc("admin_log_activity", {
          p_token: token,
          p_action: "subscription",
          p_shop: params.shopId,
          p_detail: `Renewed for ${params.days} days`,
          p_timestamp: now,
        });
        return { content: [{ type: "text", text: `Shop ${params.shopId} renewed for ${params.days} days. Expires: ${expiresAt}` }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_lock_shop",
    {
      title: "Lock Shop",
      description: "Lock a shop (set locked_at timestamp).",
      inputSchema: LockShopSchema.shape,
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
        await db.rpc("admin_log_activity", {
          p_token: token,
          p_action: "flag",
          p_shop: params.shopId,
          p_detail: "Shop locked",
          p_timestamp: now,
        });
        return { content: [{ type: "text", text: `Shop ${params.shopId} locked.` }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );

  server.registerTool(
    "framestudio_set_shop_plan",
    {
      title: "Set Shop Plan",
      description: "Change a shop's subscription plan (free/starter/beta/pro).",
      inputSchema: SetShopPlanSchema.shape,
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
