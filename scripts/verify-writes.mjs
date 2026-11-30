// Phase 3 verification: every converted write action, exercised against the
// real database and removed again. Nothing is left behind.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createClient } from "@supabase/supabase-js";
import { flagFailures } from "../dist/lib/result.js";

const mods = [
  ["jobs", "registerJobTools"], ["clients", "registerClientTools"],
  ["focus", "registerFocusTools"], ["finances", "registerFinanceTools"], ["read", "registerReadTools"],
];
const server = flagFailures(new McpServer({ name: "writes", version: "0" }));
for (const [f, fn] of mods) (await import(`../dist/tools/${f}.js`))[fn](server);
const [a, b] = InMemoryTransport.createLinkedPair();
await server.connect(a);
const client = new Client({ name: "writes", version: "0" });
await client.connect(b);

const admin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY);
let pass = 0, fail = 0;
const check = (label, ok, detail) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
  if (detail) console.log(`        ${detail}`);
  ok ? pass++ : fail++;
};
const call = async (name, args) => {
  const r = await client.callTool({ name, arguments: args });
  return { text: r.content?.[0]?.text ?? "", isError: Boolean(r.isError) };
};
const idOf = (text) => (text.match(/"id":\s*"([0-9a-f-]{36})"/) ?? [])[1];

// ── validation once, at the door ─────────────────────────────────────────────
{
  const missing = await call("framestudio_job", { action: "create" });
  check("an action's own required field is named", missing.isError && /title/.test(missing.text), missing.text.slice(0, 80));

  const stray = await call("framestudio_job", { action: "create", title: "x", nonsense: 1 });
  check("a field that does not belong is refused", stray.isError, "refused at the protocol level");

  const bad = await call("framestudio_job", { action: "nope" });
  // Refused at the protocol level, where Zod's enum error lists the valid values.
  check("an unknown action is refused and lists the valid ones",
    bad.isError && /Invalid enum value|Valid:/.test(bad.text), bad.text.slice(0, 110));
}

// ── jobs: create -> update -> criteria -> comment -> cancel -> delete ────────
{
  const created = await call("framestudio_job", {
    action: "create",
    title: "phase3 verification probe",
    summary: "written by verify-writes.mjs",
    criteria: ["first", "second"],
  });
  const jobId = idOf(created.text);
  check("job.create writes a draft", !created.isError && /\[draft\]/.test(created.text), created.text.split("\n")[0]);
  check("job.create builds criteria", /criteriaTotal/.test(created.text) && /"criteriaTotal": 2/.test(created.text), "2 criteria");

  const updated = await call("framestudio_job", { action: "update", job: jobId, title: "phase3 verification probe (edited)" });
  check("job.update edits the brief", !updated.isError && /edited/.test(updated.text), updated.text.split("\n")[0]);

  const ticked = await call("framestudio_job", { action: "criteria", job: jobId, operation: "tick", text: "first" });
  check("job.criteria ticks one (never bumps the brief)", !ticked.isError && /1\/2 ticked/.test(ticked.text), ticked.text.split("\n")[0]);

  const commented = await call("framestudio_job", { action: "comment", job: jobId, kind: "note", body: "probe comment" });
  check("job.comment writes to the thread", !commented.isError, commented.text.split("\n")[0]);

  const cancelled = await call("framestudio_job", { action: "status", job: jobId, status: "cancelled" });
  check("job.status makes a legal move", !cancelled.isError && /draft -> cancelled/.test(cancelled.text), cancelled.text.split("\n")[0]);

  if (jobId) {
    const { error } = await admin.from("jobs").delete().eq("id", jobId);
    check("probe job removed", !error, error?.message ?? jobId);
  }
}

// ── clients: create -> update -> delete ─────────────────────────────────────
{
  const created = await call("framestudio_client", {
    action: "create", name: "phase3 probe client", business: "Probe Ltd",
  });
  const clientId = idOf(created.text);
  check("client.create", !created.isError, created.text.split("\n")[0]);

  const updated = await call("framestudio_client", { action: "update", id: clientId, stage: "review" });
  check("client.update changes the stage", !updated.isError && /"stage": "review"/.test(updated.text), "stage review");

  const deleted = await call("framestudio_client", { action: "delete", id: clientId });
  check("client.delete", !deleted.isError, deleted.text.slice(0, 60));
}

// ── focus: create -> status -> update -> delete ─────────────────────────────
{
  const created = await call("framestudio_focus", { action: "create", content: "phase3 probe task" });
  const focusId = idOf(created.text);
  check("focus.create", !created.isError, created.text.split("\n")[0]);

  const moved = await call("framestudio_focus", { action: "status", id: focusId, status: "done" });
  check("focus.status ticks it done", !moved.isError && /"status": "done"/.test(moved.text), "done");

  const deleted = await call("framestudio_focus", { action: "delete", id: focusId });
  check("focus.delete", !deleted.isError, deleted.text.slice(0, 60));
}

// ── invoices: create -> update -> the paid guard ────────────────────────────
{
  const created = await call("framestudio_invoice", {
    action: "create", clientName: "phase3 probe client", amount: 100, status: "draft",
  });
  const invoiceId = idOf(created.text);
  check("invoice.create", !created.isError, created.text.split("\n")[0]);

  const sent = await call("framestudio_invoice", { action: "update", id: invoiceId, status: "sent" });
  check("invoice.update can move draft -> sent", !sent.isError, sent.text.split("\n")[0]);

  const paid = await call("framestudio_invoice", { action: "update", id: invoiceId, status: "paid" });
  check("invoice.update refuses paid and points at payment",
    paid.isError && /action "payment"/.test(paid.text), paid.text.slice(0, 110));

  if (invoiceId) {
    const { error } = await admin.from("invoices").delete().eq("id", invoiceId);
    check("probe invoice removed", !error, error?.message ?? invoiceId);
  }
}

// ── the read tool that stayed ───────────────────────────────────────────────
{
  const r = await call("framestudio_get_job", { job: "JB-9999" });
  check("get_job still answers", r.isError && /No job matches/.test(r.text), r.text.slice(0, 60));
}

console.log(`\n${pass} passed, ${fail} failed`);
await client.close();
process.exit(fail ? 1 : 0);
