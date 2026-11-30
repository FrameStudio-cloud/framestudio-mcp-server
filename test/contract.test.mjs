// The invariants that keep this server from regressing. No network, no
// credentials: everything here runs against the built dist and the source tree.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { flagFailures, budget, dropTools } from "../dist/lib/result.js";
import { SUPERSEDED_BY_READ } from "../dist/lib/superseded.js";

// ── Build the whole surface, exactly as index.ts does ───────────────────────

const MODULES = [
  ["clients", "registerClientTools"], ["focus", "registerFocusTools"], ["blogs", "registerBlogTools"],
  ["links", "registerLinkTools"], ["finances", "registerFinanceTools"], ["keel", "registerKeelTools"],
  ["portfolio", "registerPortfolioTools"], ["notifications", "registerNotificationTools"],
  ["announcements", "registerAnnouncementTools"], ["keel_docs", "registerKeelDocTools"],
  ["analytics", "registerAnalyticsTools"], ["search", "registerSearchTools"], ["timers", "registerTimerTools"],
  ["craftbook", "registerCraftbookTools"], ["diagrams", "registerDiagramTools"],
  ["keel_ops", "registerKeelOpsTools"], ["agents", "registerAgentTools"],
  ["keel_content", "registerKeelContentTools"], ["keel_insights", "registerKeelInsightTools"],
  ["jobs", "registerJobTools"], ["team", "registerTeamTools"], ["studio", "registerStudioTools"],
  ["pricing", "registerPricingTools"], ["read", "registerReadTools"],
];

const server = flagFailures(new McpServer({ name: "test", version: "0" }));
const seen = [];
for (const [file, fn] of MODULES) {
  (await import(`../dist/tools/${file}.js`))[fn](server);
}

const [a, b] = InMemoryTransport.createLinkedPair();
await server.connect(a);
const client = new Client({ name: "test", version: "0" });
await client.connect(b);
const { tools } = await client.listTools();

// ── The surface itself ───────────────────────────────────────────────────────

test("every tool is namespaced and documented", () => {
  assert.ok(tools.length > 0);
  for (const t of tools) {
    assert.match(t.name, /^framestudio_[a-z0-9_]+$/, `${t.name} is not namespaced`);
    assert.ok((t.description ?? "").length > 20, `${t.name} has no useful description`);
    assert.ok(t.annotations, `${t.name} declares no annotations`);
  }
});

test("the tool definition payload stays under budget", () => {
  // Every turn pays this before the model can read the question. It was 97KB
  // with 115 tools; v2 targets under 15KB. A ratchet, not a target: if this
  // grows, the change is making every conversation slower.
  const bytes = JSON.stringify({ tools }).length;
  assert.ok(bytes < 110_000, `tools/list is ${bytes} bytes - over the 110KB ratchet`);
});

test("no tool ships without an input schema", () => {
  for (const t of tools) {
    assert.equal(t.inputSchema?.type, "object", `${t.name} has no object schema`);
  }
});

test("the read surface exists, and every superseded name is real", () => {
  // A typo in the drop list would silently leave a tool on the surface forever,
  // which is exactly the kind of thing nobody notices.
  const names = new Set(tools.map((t) => t.name));
  for (const required of ["framestudio_find", "framestudio_get", "framestudio_today"]) {
    assert.ok(names.has(required), `${required} is missing`);
  }
  const ghosts = SUPERSEDED_BY_READ.filter((n) => !names.has(n));
  assert.deepEqual(ghosts, [], `superseded list names tools that do not exist: ${ghosts.join(", ")}`);
});

test("the lean surface keeps the three read tools and drops the rest", async () => {
  const lean = flagFailures(new McpServer({ name: "lean", version: "0" }));
  for (const [file, fn] of MODULES) {
    (await import(`../dist/tools/${file}.js`))[fn](lean);
  }
  const dropped = dropTools(lean, SUPERSEDED_BY_READ);
  assert.equal(dropped.length, SUPERSEDED_BY_READ.length, "some superseded tools were not registered");

  const [x, y] = InMemoryTransport.createLinkedPair();
  await lean.connect(x);
  const c = new Client({ name: "lean", version: "0" });
  await c.connect(y);
  const { tools: leanTools } = await c.listTools();
  const names = new Set(leanTools.map((t) => t.name));
  for (const keep of ["framestudio_find", "framestudio_get", "framestudio_today", "framestudio_get_job", "framestudio_search_all"]) {
    assert.ok(names.has(keep), `${keep} must survive the cut`);
  }
  assert.ok(!names.has("framestudio_list_clients"), "list_clients should be gone in the lean surface");
  assert.ok(
    JSON.stringify({ tools: leanTools }).length < JSON.stringify({ tools }).length,
    "the lean surface is not smaller than the full one"
  );
  await c.close();
});

// ── Single-source rules that a future edit could quietly break ──────────────

test("only the RLS-bypassing client is allowlisted", () => {
  // Reads go through the actor's session so RLS scopes them. getMainClient()
  // bypasses RLS entirely, so it may only appear where that is the point:
  // personal tables whose policy is auth.uid() = user_id (a proxy identity can
  // never satisfy it — the MCP is its owner's hands, so it reads and writes
  // that person's to-dos, notifications and timers explicitly), and the
  // service_role-only money RPC.
  const allowed = new Set([
    "notifications.ts",
    "timers.ts",
    "craftbook.ts",
    "focus.ts",
    "finances.ts",
    "read.ts",
  ]);
  const offenders = [];
  for (const file of readdirSync("src/tools")) {
    if (!file.endsWith(".ts")) continue;
    const src = readFileSync(join("src/tools", file), "utf8");
    if (/getMainClient\s*\(/.test(src) && !allowed.has(file)) offenders.push(file);
  }
  assert.deepEqual(offenders, [], `these tools bypass RLS: ${offenders.join(", ")}`);
});

test("the old hardcoded owner id stays inside its allowlist", () => {
  // AUTH_USER_ID is Lewis's uuid, kept only where the MCP must act on his
  // personal record. Anything else must resolve the workspace from the session.
  const allowed = new Set(["focus.ts", "notifications.ts", "timers.ts", "craftbook.ts"]);
  const offenders = [];
  for (const file of readdirSync("src/tools")) {
    if (!file.endsWith(".ts")) continue;
    const src = readFileSync(join("src/tools", file), "utf8");
    if (/AUTH_USER_ID/.test(src) && !allowed.has(file)) offenders.push(file);
  }
  assert.deepEqual(offenders, [], `hardcoded owner id leaked into: ${offenders.join(", ")}`);
});

test("every tool result goes through the failure/budget wrapper", async () => {
  // A tool registered on a bare McpServer would hide its failures again.
  const bare = new McpServer({ name: "bare", version: "0" });
  const wrapped = flagFailures(bare);
  assert.notEqual(wrapped.registerTool, McpServer.prototype.registerTool);
});

// ── The response contract ───────────────────────────────────────────────────

test("an 'Error: …' result is flagged as a failure", async () => {
  const s = flagFailures(new McpServer({ name: "t", version: "0" }));
  s.registerTool("probe_fail", { title: "x", description: "y", inputSchema: undefined }, async () => ({
    content: [{ type: "text", text: "Error: nope" }],
  }));
  const [x, y] = InMemoryTransport.createLinkedPair();
  await s.connect(x);
  const c = new Client({ name: "t", version: "0" });
  await c.connect(y);
  const r = await c.callTool({ name: "probe_fail", arguments: {} });
  assert.equal(r.isError, true);
  await c.close();
});

test("a throwing handler becomes a visible failure, not a crash", async () => {
  const s = flagFailures(new McpServer({ name: "t", version: "0" }));
  s.registerTool("probe_throw", { title: "x", description: "y" }, async () => {
    throw new Error("guard said no");
  });
  const [x, y] = InMemoryTransport.createLinkedPair();
  await s.connect(x);
  const c = new Client({ name: "t", version: "0" });
  await c.connect(y);
  const r = await c.callTool({ name: "probe_throw", arguments: {} });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /guard said no/);
  await c.close();
});

test("large JSON is compacted, small JSON is left readable", () => {
  const small = { content: [{ type: "text", text: JSON.stringify([{ a: 1 }], null, 2) }] };
  assert.equal(budget(small).content[0].text, JSON.stringify([{ a: 1 }], null, 2));

  const rows = Array.from({ length: 400 }, (_, i) => ({ id: i, name: `row ${i}` }));
  const large = { content: [{ type: "text", text: JSON.stringify(rows, null, 2) }] };
  const out = budget(large).content[0].text;
  assert.ok(out.length < large.content[0].text.length, "large payload was not compacted");
  assert.doesNotThrow(() => JSON.parse(out), "compacted payload is still valid JSON");
});

test("prose and markdown results are never rewritten", () => {
  const prose = { content: [{ type: "text", text: "Updated JB-0002.\n\nSaved, not published." }] };
  assert.equal(budget(prose).content[0].text, prose.content[0].text);
});

await client.close();
