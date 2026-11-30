// Phase 2 verification: the three read tools must answer what the tools they
// replace answered, and must refuse a filter they cannot honour.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createClient } from "@supabase/supabase-js";
import { flagFailures, dropTools } from "../dist/lib/result.js";
import { SUPERSEDED_BY_READ } from "../dist/lib/superseded.js";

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
  ["pricing", "registerPricingTools"], ["read", "registerReadTools"],
];

const server = flagFailures(new McpServer({ name: "read", version: "0" }));
for (const [f, fn] of mods) (await import(`../dist/tools/${f}.js`))[fn](server);

let pass = 0, fail = 0;
const check = (label, ok, detail) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
  if (detail) console.log(`        ${detail}`);
  ok ? pass++ : fail++;
};

const [a, b] = InMemoryTransport.createLinkedPair();
await server.connect(a);
const client = new Client({ name: "read", version: "0" });
await client.connect(b);

const call = async (name, args) => {
  const r = await client.callTool({ name, arguments: args });
  return { text: r.content?.[0]?.text ?? "", isError: Boolean(r.isError) };
};
const json = (t) => JSON.parse(t);

// 1. find answers what the per-table list tools used to, checked against the
//    database itself rather than against a tool that no longer exists.
{
  const admin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY);
  const countIn = async (table, scope) => {
    let q = admin.from(table).select("id", { count: "exact", head: true });
    if (scope) q = q.eq(scope.column, scope.value);
    const { count, error } = await q;
    if (error) throw error;
    return count;
  };
  const OWNER = "3c758dfd-8bb0-4654-8d30-3ca8225a0381";

  const clients = json((await call("framestudio_find", { type: "client", limit: 200 })).text);
  check("find client returns every client the database holds",
    clients.length === (await countIn("clients")), `${clients.length} rows`);

  const invoices = json((await call("framestudio_find", { type: "invoice", limit: 200 })).text);
  check("find invoice returns every invoice", invoices.length === (await countIn("invoices")),
    `${invoices.length} rows`);

  const focus = json((await call("framestudio_find", { type: "focus", limit: 200 })).text);
  check("find focus returns the owner's board",
    focus.length === (await countIn("focus_items", { column: "user_id", value: OWNER })),
    `${focus.length} rows`);

  const unread = await call("framestudio_find", { type: "notification", unread: true, limit: 5 });
  check("find notification unread=true answers without error", !unread.isError, unread.text.slice(0, 60));
}

// 2. Money decoration: ref and balance travel with the row
{
  const rows = json((await call("framestudio_find", { type: "invoice" })).text);
  const ok = rows.every((r) => /^FS-INV-\d{4}$/.test(r.ref) && typeof r.balanceDue === "number");
  check("find invoice adds ref + balanceDue", ok, rows.map((r) => `${r.ref}:${r.balanceDue}`).join(" "));

  // A draft was never sent, so it cannot be overdue money.
  const overdue = json((await call("framestudio_find", { type: "invoice", overdue: true })).text);
  check("overdue excludes drafts", overdue.every((r) => r.status !== "draft"),
    overdue.map((r) => `${r.ref}:${r.status}`).join(" ") || "none");
}

// 3. Filters that cannot be honoured are refused by name, not ignored
{
  const r = await call("framestudio_find", { type: "client", priority: "high" });
  check("an unsupported filter is refused and names the legal ones",
    r.isError && /Legal filters/.test(r.text), r.text.slice(0, 150));
}

// 4. Jobs: drafts hidden by default, assignee resolved from a name
{
  const all = json((await call("framestudio_find", { type: "job" })).text);
  const withDrafts = json((await call("framestudio_find", { type: "job", includeDrafts: true })).text);
  check("find job hides drafts unless asked", all.length <= withDrafts.length,
    `${all.length} visible, ${withDrafts.length} with drafts`);

  const mine = await call("framestudio_find", { type: "job", assignee: "benard" });
  check("assignee filter resolves a name", !mine.isError, mine.text.slice(0, 80));
}

// 5. get resolves every reference style it advertises
{
  const invoiceRows = json((await call("framestudio_find", { type: "invoice" })).text);
  const invoiceRef = invoiceRows[0].ref;
  const inv = await call("framestudio_get", { type: "invoice", ref: invoiceRef });
  check(`get invoice by ${invoiceRef}`, !inv.isError && new RegExp(`"ref":\\s*"${invoiceRef}"`).test(inv.text), inv.text.slice(0, 80));

  const jobRows = json((await call("framestudio_find", { type: "job", includeDrafts: true })).text);
  const jobRef = jobRows[0].ref;
  const job = await call("framestudio_get", { type: "job", ref: jobRef });
  check(`get job by ${jobRef}`, !job.isError && new RegExp(`"ref":\\s*"${jobRef}"`).test(job.text), job.text.slice(0, 80));

  const clients = json((await call("framestudio_find", { type: "client" })).text);
  const byName = await call("framestudio_get", { type: "client", ref: clients[0].name });
  check("get client by exact name", !byName.isError, String(clients[0].name));

  const missing = await call("framestudio_get", { type: "client", ref: "nobody at all" });
  check("get names what to do when nothing matches",
    missing.isError && /framestudio_find/.test(missing.text), missing.text.slice(0, 100));
}

// 6. today is one call and has the shape it promises
{
  const r = await call("framestudio_today", {});
  const t = json(r.text);
  const shape = ["today", "money", "jobs", "deadlines", "unread", "timers"].every((k) => k in t);
  check("today returns one situation object", !r.isError && shape,
    `overdue ${t.money?.overdue?.length ?? "?"}, awaiting review ${t.jobs?.awaitingReview?.length ?? "?"}, deadlines ${t.deadlines?.length ?? "?"}, unread ${t.unread}`);
  check("today costs less than the calls it replaces", r.text.length < 8000, `${r.text.length} bytes`);
}

// 7. The lean surface actually shrinks
{
  const before = (await client.listTools()).tools;
  const lean = [before.length, 0, 0];
  const s2 = flagFailures(new McpServer({ name: "lean", version: "0" }));
  for (const [f, fn] of mods) (await import(`../dist/tools/${f}.js`))[fn](s2);
  dropTools(s2, SUPERSEDED_BY_READ);
  const [x, y] = InMemoryTransport.createLinkedPair();
  await s2.connect(x);
  const c2 = new Client({ name: "lean", version: "0" });
  await c2.connect(y);
  const after = (await c2.listTools()).tools;
  const bytesBefore = JSON.stringify({ tools: before }).length;
  const bytesAfter = JSON.stringify({ tools: after }).length;
  check("FS_COMPAT=0 drops the superseded read tools",
    after.length < before.length && !after.some((t) => t.name === "framestudio_list_blogs"),
    `${before.length} -> ${after.length} tools, ${Math.round(bytesBefore / 1024)}KB -> ${Math.round(bytesAfter / 1024)}KB`);
  check("find/get/today survive the cut",
    ["framestudio_find", "framestudio_get", "framestudio_today"].every((n) => after.some((t) => t.name === n)));
  await c2.close();
}

console.log(`\n${pass} passed, ${fail} failed`);
await client.close();
process.exit(fail ? 1 : 0);
