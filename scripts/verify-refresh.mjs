// Does a stale session file heal itself?
//
// Writes a session with an expired access token but a valid refresh token, then
// runs the server in a child process (so the in-memory cache cannot mask it) and
// checks the file was refreshed and rewritten.
import { createClient } from "@supabase/supabase-js";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const url = process.env.SUPABASE_URL;
const anonKey = process.env.SUPABASE_ANON_KEY;
const secretKey = process.env.SUPABASE_SECRET_KEY;
const file = process.env.FS_MCP_SESSION_FILE;
const email = process.argv[2] ?? "kamaunathaniel04@gmail.com";

let pass = 0;
let fail = 0;
const check = (label, ok, detail) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
  if (detail) console.log(`        ${String(detail).slice(0, 150)}`);
  ok ? pass++ : fail++;
};

const admin = createClient(url, secretKey, {
  auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
});
const { data: link } = await admin.auth.admin.generateLink({ type: "magiclink", email });
const { data: verified } = await createClient(url, anonKey, {
  auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
}).auth.verifyOtp({ token_hash: link.properties.hashed_token, type: "magiclink" });

const stale = {
  email,
  access_token: verified.session.access_token,
  refresh_token: verified.session.refresh_token,
  expires_at: Math.floor(Date.now() / 1000) - 60, // an hour ago, in effect
};
writeFileSync(file, JSON.stringify(stale, null, 2));
console.log(`wrote a session expiring in the past (${stale.access_token.slice(-6)})`);

// A separate process, because getActorClient() caches per process.
const child = spawnSync(
  process.execPath,
  [
    "--input-type=module",
    "-e",
    `
    const { getDb } = await import("./dist/supabase.js");
    const db = await getDb();
    const { data, error } = await db.from("clients").select("id").limit(1);
    if (error) { console.error("CALL FAILED:", error.message); process.exit(2); }
    console.log("CALL OK", data.length);
    `,
  ],
  { env: process.env, encoding: "utf8" }
);

check("the call with a stale token succeeds", child.status === 0, (child.stdout || child.stderr).trim().slice(0, 120));

const after = JSON.parse(readFileSync(file, "utf8"));
check("the access token was refreshed", after.access_token !== stale.access_token, `${stale.access_token.slice(-6)} -> ${after.access_token.slice(-6)}`);
check("the file now expires in the future", after.expires_at > Math.floor(Date.now() / 1000), new Date(after.expires_at * 1000).toISOString());
check("the refresh token was rotated and saved", after.refresh_token !== stale.refresh_token, "GoTrue rotates on use");

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
