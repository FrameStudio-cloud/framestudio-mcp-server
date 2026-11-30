// Audit harness: measure exactly what this server sends to a model, and how
// fast it answers. Run with: node scripts/audit.mjs
// Imports the built dist so the numbers reflect what a client receives.

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { dropTools, flagFailures } from "../dist/lib/result.js";
import { SUPERSEDED_BY_READ } from "../dist/lib/superseded.js";

const t0 = performance.now();

// Same registration order as src/index.ts
const mods = [
  ["clients", "registerClientTools"],
  ["focus", "registerFocusTools"],
  ["blogs", "registerBlogTools"],
  ["links", "registerLinkTools"],
  ["finances", "registerFinanceTools"],
  ["keel", "registerKeelTools"],
  ["portfolio", "registerPortfolioTools"],
  ["notifications", "registerNotificationTools"],
  ["announcements", "registerAnnouncementTools"],
  ["keel_docs", "registerKeelDocTools"],
  ["analytics", "registerAnalyticsTools"],
  ["search", "registerSearchTools"],
  ["timers", "registerTimerTools"],
  ["craftbook", "registerCraftbookTools"],
  ["diagrams", "registerDiagramTools"],
  ["keel_ops", "registerKeelOpsTools"],
  ["agents", "registerAgentTools"],
  ["keel_content", "registerKeelContentTools"],
  ["keel_insights", "registerKeelInsightTools"],
  ["jobs", "registerJobTools"],
  ["team", "registerTeamTools"],
  ["studio", "registerStudioTools"],
  ["pricing", "registerPricingTools"],
  ["read", "registerReadTools"],
];

const server = flagFailures(new McpServer({ name: "audit", version: "0" }));
for (const [file, fn] of mods) {
  const mod = await import(`../dist/tools/${file}.js`);
  mod[fn](server);
}
if (process.env.FS_COMPAT === "0") dropTools(server, SUPERSEDED_BY_READ);
const tRegistered = performance.now();

const [a, b] = InMemoryTransport.createLinkedPair();
await server.connect(a);
const client = new Client({ name: "audit", version: "0" });
await client.connect(b);

const tConnected = performance.now();
const { tools } = await client.listTools();
const tListed = performance.now();

// The payload a client pays for on EVERY turn
const wire = JSON.stringify({ tools });
const chars = wire.length;

// Where the weight is
const rows = tools.map((t) => ({
  name: t.name,
  bytes: JSON.stringify(t).length,
  descChars: (t.description ?? "").length,
  props: Object.keys(t.inputSchema?.properties ?? {}).length,
}));
rows.sort((x, y) => y.bytes - x.bytes);

const descTotal = rows.reduce((s, r) => s + r.descChars, 0);
const schemaTotal = rows.reduce((s, r) => s + JSON.stringify(tools.find((t) => t.name === r.name).inputSchema).length, 0);

const byDomain = {};
for (const r of rows) {
  const d = r.name.replace("framestudio_", "").split("_")[0];
  byDomain[d] = byDomain[d] ?? { tools: 0, bytes: 0 };
  byDomain[d].tools++;
  byDomain[d].bytes += r.bytes;
}

console.log("=== SIZE ON THE WIRE (every turn pays this) ===");
console.log(`tools:              ${tools.length}`);
console.log(`JSON bytes:         ${chars.toLocaleString()}`);
console.log(`~tokens (chars/4):  ${Math.round(chars / 4).toLocaleString()}`);
console.log(`description chars:  ${descTotal.toLocaleString()} (~${Math.round(descTotal / 4).toLocaleString()} tokens)`);
console.log(`inputSchema chars:  ${schemaTotal.toLocaleString()} (~${Math.round(schemaTotal / 4).toLocaleString()} tokens)`);

console.log("\n=== HEAVIEST 15 TOOLS (bytes of their own definition) ===");
for (const r of rows.slice(0, 15)) console.log(`${String(r.bytes).padStart(6)}  ${String(r.props).padStart(3)} params  ${r.name}`);

console.log("\n=== BY DOMAIN ===");
for (const [d, v] of Object.entries(byDomain).sort((x, y) => y[1].bytes - x[1].bytes))
  console.log(`${String(v.bytes).padStart(6)}  ${String(v.tools).padStart(3)} tools  ${d}`);

console.log("\n=== TIMING (in-process, no network) ===");
console.log(`import+register: ${(tRegistered - t0).toFixed(0)}ms`);
console.log(`connect:         ${(tConnected - tRegistered).toFixed(0)}ms`);
console.log(`tools/list:      ${(tListed - tConnected).toFixed(0)}ms`);

await client.close();
await server.close();
