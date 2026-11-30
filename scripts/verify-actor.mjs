// Proves the actor path end to end: GoTrue session -> JWT -> auth.uid() ->
// jobs_guard() -> a real row with a real workspace. Creates one draft job and
// removes it again, so it leaves nothing behind.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createClient } from "@supabase/supabase-js";
import { flagFailures } from "../dist/lib/result.js";

const server = flagFailures(new McpServer({ name: "actor", version: "0" }));
(await import("../dist/tools/jobs.js")).registerJobTools(server);
const [a, b] = InMemoryTransport.createLinkedPair();
await server.connect(a);
const client = new Client({ name: "actor", version: "0" });
await client.connect(b);

async function call(name, args) {
  const r = await client.callTool({ name, arguments: args });
  return { text: r.content?.[0]?.text ?? "", isError: Boolean(r.isError) };
}

let pass = 0, fail = 0;
const check = (label, ok, detail) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
  if (detail) console.log(`        ${detail}`);
  ok ? pass++ : fail++;
};

// 1. Sign-in and identity
{
  const { data, error } = await createClient(process.env.SUPABASE_URL, process.env.SUPABASE_ANON_KEY)
    .auth.signInWithPassword({
      email: process.env.FS_MCP_EMAIL,
      password: process.env.FS_MCP_PASSWORD,
    });
  check("signs in through GoTrue", !error, error?.message ?? `sub=${data.session?.user.id}`);
  const { data: access } = await createClient(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_ANON_KEY,
    { global: { headers: { Authorization: `Bearer ${data.session.access_token}` } } }
  ).rpc("get_my_access");
  check("account is active with capabilities",
    access?.status === "active" && !access?.mustChangePassword && access?.permissions?.length > 0,
    `status=${access?.status} mustChangePassword=${access?.mustChangePassword} caps=${JSON.stringify(access?.permissions)} workspace=${access?.workspaceId === process.env.EXPECTED_WORKSPACE ? "owner's" : access?.workspaceId}`);
}

// 2. The actor path is reached (this used to fail on configuration)
{
  const r = await call("framestudio_job", { action: "assign", job: "JB-9999", assignee: "nobody" });
  check("guarded write reaches the database instead of refusing to start",
    r.isError && /No job matches/i.test(r.text), r.text.slice(0, 120));
}

// 3. A real write: insert through jobs_guard(), then remove it
{
  const created = await call("framestudio_job", {
    action: "create",
    title: "MCP actor verification - delete me",
    summary: "Proves the actor path writes a row with a real workspace and number_seq.",
  });
  const ok = !created.isError;
  check("job.create writes as the bot", ok, created.text.split("\n")[0]);

  const id = (created.text.match(/"id":\s*"([0-9a-f-]{36})"/) ?? [])[1];
  if (id) {
    const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY);
    const { error } = await db.from("jobs").delete().eq("id", id);
    check("probe row deleted again", !error, error?.message ?? `removed ${id}`);
  } else {
    check("probe row deleted again", false, "could not read the created id");
  }
}

console.log(`\n${pass} passed, ${fail} failed`);
await client.close();
process.exit(fail ? 1 : 0);
