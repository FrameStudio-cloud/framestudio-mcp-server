/**
 * The registration list used by the harness scripts.
 *
 * It lives in one file because it has now gone stale three times: every script
 * carried its own copy, so deleting or adding a domain broke the probes that
 * were supposed to catch mistakes. `test/contract.test.mjs` asserts this list
 * matches what `src/index.ts` registers.
 */
export const MODULES = [
  ["clients", "registerClientTools"],
  ["focus", "registerFocusTools"],
  ["links", "registerLinkTools"],
  ["finances", "registerFinanceTools"],
  ["keel", "registerKeelTools"],
  ["notifications", "registerNotificationTools"],
  ["announcements", "registerAnnouncementTools"],
  ["keel_docs", "registerKeelDocTools"],
  ["analytics", "registerAnalyticsTools"],
  ["search", "registerSearchTools"],
  ["timers", "registerTimerTools"],
  ["craftbook", "registerCraftbookTools"],
  ["diagrams", "registerDiagramTools"],
  ["keel_ops", "registerKeelOpsTools"],
  ["keel_content", "registerKeelContentTools"],
  ["keel_insights", "registerKeelInsightTools"],
  ["jobs", "registerJobTools"],
  ["team", "registerTeamTools"],
  ["studio", "registerStudioTools"],
  ["pricing", "registerPricingTools"],
  ["content", "registerContentTools"],
  ["read", "registerReadTools"],
];
