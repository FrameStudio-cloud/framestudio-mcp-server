// Proves/disproves the publish path: enforce_publish_cap() reads team_can(),
// which is false without a JWT. A throwaway row is created only if it succeeds.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

const server = new McpServer({ name: "pub", version: "0" });
for (const [f, fn] of [["portfolio","registerPortfolioTools"],["blogs","registerBlogTools"]])
  (await import(`../dist/tools/${f}.js`))[fn](server);
const [a, b] = InMemoryTransport.createLinkedPair();
await server.connect(a);
const client = new Client({ name: "pub", version: "0" });
await client.connect(b);

async function call(name, args) {
  const res = await client.callTool({ name, arguments: args });
  return (res.content?.[0]?.text ?? "").replace(/\s+/g, " ").slice(0, 200);
}

// 1. unpublished portfolio (should work)
console.log("portfolio unpublished ->", await call("framestudio_create_portfolio", {
  title: "AUDIT PROBE delete me", slug: "audit-probe-delete-me", summary: "probe",
}));
// 2. published portfolio (publish trigger)
console.log("portfolio PUBLISHED  ->", await call("framestudio_create_portfolio", {
  title: "AUDIT PROBE PUBLISHED delete me", slug: "audit-probe-published-delete-me",
  summary: "probe", published: true,
}));
// 3. published blog
console.log("blog PUBLISHED       ->", await call("framestudio_create_blog", {
  title: "AUDIT PROBE BLOG delete me", site: "framestudio", published: true,
}));
await client.close();
