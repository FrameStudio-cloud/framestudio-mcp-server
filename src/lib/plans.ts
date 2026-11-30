/**
 * Mirrors `PLAN_MONTHLY_PRICES` in
 * framestudio-dashboard/src/lib/constants.js.
 *
 * This module exists because `tools/keel.ts` used to hold a second copy that
 * disagreed with the dashboard — `{ starter: 1000, pro: 2000 }` here against
 * `{ starter: 0, pro: 1000 }` there — so `renew_shop { recordPayment: true }`
 * on a pro shop recorded KES 2,000 for a month that costs 1,000. A renewal
 * payment is money; the number may only live in one place per side of the wire,
 * and this side names the other one.
 */
export const PLAN_MONTHLY_PRICES = {
  free: 0,
  starter: 0,
  beta: 500,
  pro: 1000,
} as const;

export type PlanId = keyof typeof PLAN_MONTHLY_PRICES;

export function monthlyPrice(plan: string | null | undefined): number {
  return PLAN_MONTHLY_PRICES[(plan ?? "") as PlanId] ?? 0;
}
