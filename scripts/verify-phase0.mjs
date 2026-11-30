// Phase 0 verification: every fix proved by a call, none by reading the diff.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createClient } from "@supabase/supabase-js";
import { flagFailures } from "../dist/lib/result.js";

// Same wrapper index.ts installs — without it this harness would test a server
// that reports failures as successes, which is the bug under test.
const server = flagFailures(new McpServer({ name: "verify", version: "0" }));
const mods = [
  ["clients", "registerClientTools"], ["search", "registerSearchTools"],
  ["finances", "registerFinanceTools"], ["analytics", "registerAnalyticsTools"],
  ["blogs", "registerBlogTools"], ["portfolio", "registerPortfolioTools"],
  ["jobs", "registerJobTools"], ["read", "registerReadTools"],
];
for (const [f, fn] of mods) (await import(`../dist/tools/${f}.js`))[fn](server);

const [a, b] = InMemoryTransport.createLinkedPair();
await server.connect(a);
const client = new Client({ name: "verify", version: "0" });
await client.connect(b);

let pass = 0, fail = 0;
function check(label, ok, detail) {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
  if (detail) console.log(`        ${detail}`);
  ok ? pass++ : fail++;
}

async function call(name, args) {
  const r = await client.callTool({ name, arguments: args });
  return { text: r.content?.[0]?.text ?? "", isError: Boolean(r.isError) };
}

// 1. isError: a failure must be reported as a failure
{
  const r = await call("framestudio_job", { action: "assign", job: "JB-9999", assignee: "nobody" });
  check("a refused guarded write sets isError", r.isError, r.text.slice(0, 120));
}

// 2. Search: a comma and a paren are text, not filter grammar
{
  const comma = await call("framestudio_find", { type: "client", search: "Kariuki, John" });
  check("search with a comma no longer fails", !comma.isError, comma.text.slice(0, 80));
  const paren = await call("framestudio_find", { type: "client", search: "Acme (K) Ltd" });
  check("search with a paren no longer errors", !paren.isError, paren.text.slice(0, 80));
  const all = await call("framestudio_search_all", { query: "Acme, Ltd" });
  check("search_all with a comma no longer fails", !all.isError, all.text.slice(0, 80));
}

// 3. Money: the snapshot must carry amount_paid, not just income
{
  const r = await call("framestudio_dashboard_summary", {});
  const s = JSON.parse(r.text);
  check("dashboard_summary reports totalPaid", "totalPaid" in s, `totalPaid=${s.totalPaid} totalRevenue=${s.totalRevenue} outstanding=${s.totalOutstanding}`);
  check("dashboard_summary no longer claims shops", !r.text.includes("shops"));
}

// 4. Money: status=paid can no longer bypass the payment path
{
  const r = await call("framestudio_invoice", { action: "update", id: "00000000-0000-0000-0000-000000000000", status: "paid" });
  check("invoice.update refuses status=paid", r.isError && /action "payment"/.test(r.text), r.text.slice(0, 160));
}

// 5. Money: the RPC is reachable with this credential (a rejected amount proves
//    execute permission; a 42501 would mean the right is missing).
{
  const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY);
  const { error } = await db.rpc("record_invoice_payment", {
    p_invoice_id: "00000000-0000-0000-0000-000000000000",
    p_amount: -1,
    p_reference: null,
    p_method: "M-Pesa",
    p_paid_at: new Date().toISOString(),
  });
  const reachable = Boolean(error) && !/permission denied|42501/i.test(error.message);
  check("record_invoice_payment is executable by this credential", reachable, error?.message ?? "no error (unexpected)");
}

// 6. Content writes now go through a real identity: create a draft, then remove
//    it. This check used to assert that publishing FAILED (it did, before the
//    actor existed) - which is why the first version of this script left a
//    published post behind when the fix landed. It now cleans up after itself.
{
  const created = await call("framestudio_create_blog", {
    title: "phase0 verification probe", site: "framestudio",
  });
  check("create_blog writes a draft as the actor", !created.isError, created.text.split("\n")[0].slice(0, 120));

  const id = (created.text.match(/"id":\s*"([0-9a-f-]{36})"/) ?? [])[1];
  if (id) {
    const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY);
    const { error } = await db.from("blogs").delete().eq("id", id);
    check("probe post deleted again", !error, error?.message ?? `removed ${id}`);
  } else {
    check("probe post deleted again", false, "could not read the created id");
  }
}

// 7. Invoice list is a list: no items blob, and a balance per row
{
  const r = await call("framestudio_find", { type: "invoice", limit: 3 });
  const rows = JSON.parse(r.text);
  check("find invoice returns balanceDue and drops items",
    Array.isArray(rows) && rows.every((x) => "balanceDue" in x && !("items" in x)),
    `${r.text.length} bytes for ${rows.length} rows`);
}

console.log(`\n${pass} passed, ${fail} failed`);
await client.close();
process.exit(fail ? 1 : 0);
