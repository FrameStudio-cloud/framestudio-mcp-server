// Baseline: call every read-only tool that needs no arguments and record what
// comes back. Run before and after the identity change; any row that appears or
// disappears is a regression the diff will name.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { writeFileSync } from "node:fs";
import { flagFailures } from "../dist/lib/result.js";

const mods = [
  ["clients", "registerClientTools"], ["focus", "registerFocusTools"], ["blogs", "registerBlogTools"],
  ["links", "registerLinkTools"], ["finances", "registerFinanceTools"], ["keel", "registerKeelTools"],
  ["portfolio", "registerPortfolioTools"], ["notifications", "registerNotificationTools"],
  ["announcements", "registerAnnouncementTools"], ["keel_docs", "registerKeelDocTools"],
  ["analytics", "registerAnalyticsTools"], ["search", "registerSearchTools"], ["timers", "registerTimerTools"],
  ["craftbook", "registerCraftbookTools"], ["diagrams", "registerDiagramTools"],
  ["keel_ops", "registerKeelOpsTools"], ["agents", "registerAgentTools"],
  ["keel_content", "registerKeelContentTools"], ["keel_insights", "registerKeelInsightTools"],
  ["jobs", "registerJobTools"], ["team", "registerTeamTools"], ["studio", "registerStudioTools"],
  ["pricing", "registerPricingTools"],
];

const server = flagFailures(new McpServer({ name: "snapshot", version: "0" }));
for (const [f, fn] of mods) (await import(`../dist/tools/${f}.js`))[fn](server);
const [a, b] = InMemoryTransport.createLinkedPair();
await server.connect(a);
const client = new Client({ name: "snapshot", version: "0" });
await client.connect(b);

const { tools } = await client.listTools();
const target = process.argv[2] ?? "snapshot.json";

const out = {};
for (const t of tools) {
  if (!t.annotations?.readOnlyHint) continue;
  const required = t.inputSchema?.required ?? [];
  if (required.length) continue; // needs an id or a search term; not comparable
  const res = await client.callTool({ name: t.name, arguments: {} });
  const text = res.content?.[0]?.text ?? "";
  let count = null;
  try {
    const parsed = JSON.parse(text);
    count = Array.isArray(parsed) ? parsed.length : Array.isArray(parsed?.items) ? parsed.items.length : null;
  } catch { /* markdown or prose */ }
  out[t.name] = { error: Boolean(res.isError), chars: text.length, count, head: text.slice(0, 70).replace(/\s+/g, " ") };
}

writeFileSync(target, JSON.stringify(out, null, 2));
console.log(`${Object.keys(out).length} read tools captured -> ${target}`);
await client.close();
