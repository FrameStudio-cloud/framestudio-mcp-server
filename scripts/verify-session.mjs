// What can the machine's current session actually do?
//
//   node scripts/verify-session.mjs
//
// Reads the saved session, then asks the real tools the three questions that
// separate identity from permission:
//   1. who is this (the database's answer, not the file's)
//   2. what can they read      (find type=client)
//   3. what can they write     (client.create - refused or allowed, by role)
//
// Uses the session file exactly as the MCP server does, so this is the same
// code path opencode runs after a restart.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createClient } from "@supabase/supabase-js";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { flagFailures } from "../dist/lib/result.js";
import { MODULES } from "./_modules.mjs";

const file = process.env.FS_MCP_SESSION_FILE ?? join(homedir(), ".secrets", "framestudio-mcp.json");
if (!existsSync(file)) {
  console.error(`No session at ${file}. Run: fs-mcp login`);
  process.exit(1);
}
const saved = JSON.parse(readFileSync(file, "utf8"));
process.env.FS_MCP_SESSION_FILE = file;

const url = process.env.SUPABASE_URL;
const anonKey = process.env.SUPABASE_ANON_KEY;
const serviceKey = process.env.SUPABASE_SECRET_KEY;

// 1. what the session file says, refreshed if stale
const auth = createClient(url, anonKey, {
  auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
});
let token = saved.access_token;
if (!saved.expires_at || saved.expires_at - 60 < Math.floor(Date.now() / 1000)) {
  const { data } = await auth.auth.refreshSession({ refresh_token: saved.refresh_token });
  token = data?.session?.access_token ?? token;
}

const asThem = createClient(url, anonKey, {
  auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  global: { headers: { Authorization: `Bearer ${token}` } },
});
const { data: access } = await asThem.rpc("get_my_access");
const caps = Array.isArray(access?.permissions) ? access.permissions : [];

console.log(`\nSession file : ${file}`);
console.log(`Account      : ${saved.email}`);
console.log(`Connection   : ${saved.connection_id ?? "(none - password login)"}`);
console.log(`Role         : ${access?.roleSlug ?? "(owner)"}   isOwner: ${access?.isOwner}`);
console.log(`Capabilities : ${caps.includes("*") ? "all (*)" : caps.length}`);
console.log(`clients:view : ${caps.includes("*") || caps.includes("clients:view")}`);
console.log(`clients:create: ${caps.includes("*") || caps.includes("clients:create")}`);

// 2. the tools, over the same MCP transport opencode uses
const server = flagFailures(new McpServer({ name: "session", version: "0" }));
for (const [mod, fn] of MODULES) (await import(`../dist/tools/${mod}.js`))[fn](server);
const [a, b] = InMemoryTransport.createLinkedPair();
await server.connect(a);
const client = new Client({ name: "session", version: "0" });
await client.connect(b);

const call = async (name, args) => {
  const r = await client.callTool({ name, arguments: args });
  return { text: r.content?.[0]?.text ?? "", isError: Boolean(r.isError) };
};

const clients = await call("framestudio_find", { type: "client" });
const clientCount = (() => {
  try {
    return JSON.parse(clients.text).length;
  } catch {
    return "unparseable";
  }
})();
const created = await call("framestudio_client", {
  action: "create",
  name: `session probe ${Date.now()}`,
  business: "Probe Ltd",
});

console.log(`\nfind type=client  -> ${clients.isError ? "error" : `${clientCount} rows`}`);
console.log(`client.create     -> ${created.isError ? "REFUSED" : "allowed"}: ${created.text.replace(/\s+/g, " ").slice(0, 110)}`);

if (!created.isError && serviceKey) {
  const id = (created.text.match(/"id":\s*"([0-9a-f-]{36})"/) ?? [])[1];
  if (id) {
    const admin = createClient(url, serviceKey);
    await admin.from("clients").delete().eq("id", id);
    console.log("(probe client removed)");
  }
}

// 3. the connection row, if this came through the device flow
if (saved.connection_id && serviceKey) {
  const admin = createClient(url, serviceKey);
  const { data: row } = await admin
    .from("mcp_connections")
    .select("client_label,status,claimed_at,last_seen_at,capabilities_snapshot")
    .eq("id", saved.connection_id)
    .maybeSingle();
  console.log(`\nConnection row   : ${row ? `${row.client_label} · ${row.status} · ${row.capabilities_snapshot?.length ?? 0} caps at consent` : "missing"}`);
}

await client.close();
