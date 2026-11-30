// Acceptance test for per-person identity.
//
//   node scripts/verify-person.mjs <email>
//
// Bootstraps a session for that person the way `fs-mcp login` will (service key
// + magic-link handoff — the spike proved this), points the server at it, and
// then asks the same questions twice. Run it as Lewis and as Nathan and compare:
// the tool calls must be identical, the answers must not be.
import { createClient } from "@supabase/supabase-js";
import { writeFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { flagFailures } from "../dist/lib/result.js";
import { MODULES } from "./_modules.mjs";

const email = process.argv[2];
if (!email) {
  console.error("Usage: node scripts/verify-person.mjs <member-email>");
  process.exit(1);
}

const url = process.env.SUPABASE_URL;
const anonKey = process.env.SUPABASE_ANON_KEY;
const secretKey = process.env.SUPABASE_SECRET_KEY;
const sessionFile = process.env.FS_MCP_SESSION_FILE;

// ── bootstrap: the dashboard's approve step, simulated ──────────────────────
const admin = createClient(url, secretKey, {
  auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
});
const { data: link, error: linkErr } = await admin.auth.admin.generateLink({
  type: "magiclink",
  email,
});
if (linkErr) {
  console.error("generateLink failed:", linkErr.message);
  process.exit(1);
}
const { data: verified, error: verifyErr } = await createClient(url, anonKey, {
  auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
}).auth.verifyOtp({ token_hash: link.properties.hashed_token, type: "magiclink" });
if (verifyErr || !verified.session) {
  console.error("verifyOtp failed:", verifyErr?.message ?? "no session");
  process.exit(1);
}

writeFileSync(
  sessionFile,
  JSON.stringify(
    {
      email,
      access_token: verified.session.access_token,
      refresh_token: verified.session.refresh_token,
      expires_at: verified.session.expires_at,
    },
    null,
    2
  )
);

// ── now behave exactly like the server does ─────────────────────────────────
const server = flagFailures(new McpServer({ name: "person", version: "0" }));
for (const [file, fn] of MODULES) (await import(`../dist/tools/${file}.js`))[fn](server);
const [a, b] = InMemoryTransport.createLinkedPair();
await server.connect(a);
const client = new Client({ name: "person", version: "0" });
await client.connect(b);

const call = async (name, args) => {
  const r = await client.callTool({ name, arguments: args });
  return { text: r.content?.[0]?.text ?? "", isError: Boolean(r.isError) };
};

let pass = 0;
let fail = 0;
const check = (label, ok, detail) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
  if (detail) console.log(`        ${String(detail).slice(0, 160)}`);
  ok ? pass++ : fail++;
};

// who is this session, per the database
const { data: access } = await createClient(url, anonKey, {
  global: { headers: { Authorization: `Bearer ${verified.session.access_token}` } },
}).rpc("get_my_access");

console.log(`\n=== acting as ${email} ===`);
console.log(`  sub        : ${verified.session.user.id}`);
console.log(`  role       : ${access?.roleSlug ?? "(owner)"}   isOwner: ${access?.isOwner}`);
console.log(`  caps       : ${access?.permissions?.length ?? 0}`);
console.log(`  clients:create : ${access?.permissions?.includes("*") || access?.permissions?.includes("clients:create")}`);

// 1. the session file is picked up, and the call runs as this person
const jobs = await call("framestudio_find", { type: "job", includeDrafts: true });
check("the session file is used (jobs visible)", !jobs.isError, jobs.text.slice(0, 70));

// 2. a write the person may or may not be allowed to make
const created = await call("framestudio_client", {
  action: "create",
  name: `identity probe ${Date.now()}`,
  business: "Probe Ltd",
});
const allowed = access?.permissions?.includes("*") || access?.permissions?.includes("clients:create");
check(
  `client.create is ${allowed ? "allowed" : "refused"} for this role`,
  allowed ? !created.isError : created.isError,
  created.text.slice(0, 150)
);

// 3. clean up anything the probe created
const id = (created.text.match(/"id":\s*"([0-9a-f-]{36})"/) ?? [])[1];
if (id && !created.isError) {
  const { error } = await admin.from("clients").delete().eq("id", id);
  check("probe client removed", !error, error?.message ?? id);
}

await client.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
