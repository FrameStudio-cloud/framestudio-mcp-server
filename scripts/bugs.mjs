import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

const server = new McpServer({ name: "bug", version: "0" });
for (const [f, fn] of [["clients","registerClientTools"],["search","registerSearchTools"],["finances","registerFinanceTools"]])
  (await import(`../dist/tools/${f}.js`))[fn](server);
const [a, b] = InMemoryTransport.createLinkedPair();
await server.connect(a);
const client = new Client({ name: "bug", version: "0" });
await client.connect(b);

const cases = [
  ["clients: search with comma", "framestudio_list_clients", { search: "Kariuki, John" }],
  ["clients: search with paren", "framestudio_list_clients", { search: "Acme (K) Ltd" }],
  ["search_all: comma", "framestudio_search_all", { query: "Acme, Ltd" }],
  ["invoices: overdueOnly", "framestudio_list_invoices", { overdueOnly: true }],
];
for (const [label, name, args] of cases) {
  const res = await client.callTool({ name, arguments: args });
  const t = (res.content?.[0]?.text ?? "").slice(0, 160).replace(/\s+/g, " ");
  console.log(`${label.padEnd(30)} -> ${t}`);
}
await client.close();
