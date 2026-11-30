// Latency probe: what a real tool call costs, over the real network.
// Run with the same env the MCP client passes:
//   node scripts/latency.mjs
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

const mods = [
  ["clients", "registerClientTools"], ["finances", "registerFinanceTools"],
  ["analytics", "registerAnalyticsTools"], ["search", "registerSearchTools"],
  ["jobs", "registerJobTools"], ["keel", "registerKeelTools"],
  ["studio", "registerStudioTools"], ["pricing", "registerPricingTools"], ["read", "registerReadTools"],
  ["team", "registerTeamTools"], ["focus", "registerFocusTools"],
];

const server = new McpServer({ name: "lat", version: "0" });
for (const [f, fn] of mods) (await import(`../dist/tools/${f}.js`))[fn](server);
const [a, b] = InMemoryTransport.createLinkedPair();
await server.connect(a);
const client = new Client({ name: "lat", version: "0" });
await client.connect(b);

const probes = [
  ["find clients", "framestudio_find", { type: "client", limit: 5 }],
  ["headline read", "framestudio_dashboard_summary", {}],
  ["cross-domain search", "framestudio_search_all", { query: "co" }],
  ["find jobs", "framestudio_find", { type: "job", limit: 10 }],
  ["find pricing", "framestudio_find", { type: "price" }],
  ["list keel shops", "framestudio_list_keel_shops", {}],
  ["find team", "framestudio_find", { type: "team" }],
  ["find library", "framestudio_find", { type: "library" }],
  ["today", "framestudio_today", {}],
];

console.log("call".padEnd(24), "ms".padStart(7), "reply bytes".padStart(12));
for (const [label, name, args] of probes) {
  const t = performance.now();
  let out = "";
  try {
    const res = await client.callTool({ name, arguments: args });
    out = res.content?.[0]?.text ?? "";
  } catch (e) { out = String(e); }
  const ms = performance.now() - t;
  const first = out.slice(0, 90).replace(/\s+/g, " ");
  console.log(label.padEnd(24), ms.toFixed(0).padStart(7), String(out.length).padStart(12), " ", first);
}
await client.close();
