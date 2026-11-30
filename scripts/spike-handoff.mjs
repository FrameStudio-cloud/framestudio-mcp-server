// Phase A spike: can the dashboard hand a CLI a real session for a *specific*
// person, without sending an email and without their password?
//
// If this works, the MCP can act as the person who consented, so RLS and
// team_can() decide everything and no permission matrix is re-implemented.
//
// Run: node scripts/spike-handoff.mjs <email-of-a-non-owner-member>
import { createClient } from "@supabase/supabase-js";

const url = process.env.SUPABASE_URL;
const anonKey = process.env.SUPABASE_ANON_KEY;
const secretKey = process.env.SUPABASE_SECRET_KEY;
const email = process.argv[2];

if (!url || !anonKey || !secretKey) {
  console.error("Needs SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SECRET_KEY");
  process.exit(1);
}
if (!email) {
  console.error("Usage: node scripts/spike-handoff.mjs <member-email>");
  process.exit(1);
}

const admin = createClient(url, secretKey, {
  auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
});

const redact = (t) => (t ? `${t.slice(0, 6)}…${t.slice(-4)} (${t.length} chars)` : String(t));

console.log(`\n=== 1. generateLink(magiclink) for ${email} ===`);
const { data: link, error: linkErr } = await admin.auth.admin.generateLink({
  type: "magiclink",
  email,
});
if (linkErr) {
  console.log("FAILED:", linkErr.message, `(${linkErr.status ?? "?"})`);
  process.exit(1);
}
console.log("  user            :", link.user?.id, link.user?.email);
console.log("  hashed_token    :", redact(link.properties?.hashed_token));
console.log("  action_link     :", link.properties?.action_link?.slice(0, 60) + "…");
console.log("  verification_type:", link.properties?.verification_type);

console.log("\n=== 2. exchange the hash for a session (anon client, as a CLI would) ===");
const cli = createClient(url, anonKey, {
  auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
});
const t0 = Date.now();
const { data: verified, error: verifyErr } = await cli.auth.verifyOtp({
  token_hash: link.properties.hashed_token,
  type: "magiclink",
});
if (verifyErr) {
  console.log("FAILED:", verifyErr.message);
  process.exit(1);
}
const session = verified.session;
console.log("  sub             :", session.user.id);
console.log("  email           :", session.user.email);
console.log("  expires_at      :", new Date(session.expires_at * 1000).toISOString(), `(in ${Math.round((session.expires_at * 1000 - Date.now()) / 60000)} min)`);
console.log("  refresh present :", Boolean(session.refresh_token));
console.log("  exchanged in    :", Date.now() - t0, "ms");

console.log("\n=== 3. is it really that person? ask the database ===");
const asPerson = createClient(url, anonKey, {
  auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  global: { headers: { Authorization: `Bearer ${session.access_token}` } },
});
const { data: access, error: accessErr } = await asPerson.rpc("get_my_access");
if (accessErr) {
  console.log("  get_my_access FAILED:", accessErr.message);
} else {
  console.log("  status          :", access.status);
  console.log("  isOwner         :", access.isOwner);
  console.log("  roleSlug        :", access.roleSlug);
  console.log("  workspaceId     :", access.workspaceId);
  console.log("  permissions     :", access.permissions.length, JSON.stringify(access.permissions.slice(0, 8)), "…");
  console.log("  sub === caller  :", session.user.id === access.workspaceId ? "(this member owns the workspace)" : "(member of someone else's workspace)");
}

console.log("\n=== 4. is the hash single-use? try it again ===");
const second = await createClient(url, anonKey, {
  auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
}).auth.verifyOtp({ token_hash: link.properties.hashed_token, type: "magiclink" });
console.log("  second attempt  :", second.error ? `refused — ${second.error.message}` : "ACCEPTED (not single-use!)");

console.log("\n=== 5. what admin session controls exist in this supabase-js? ===");
const adminApi = Object.getOwnPropertyNames(Object.getPrototypeOf(admin.auth.admin)).filter((m) =>
  /session|signout|revoke/i.test(m)
);
console.log("  methods         :", adminApi.length ? adminApi.join(", ") : "(none matching session/signout/revoke)");
console.log("  auth.admin keys :", Object.keys(admin.auth.admin).filter((k) => /session|signout/i.test(k)).join(", ") || "(none)");

console.log("\n=== 6. clean up: drop the session this spike created ===");
const { error: signOutErr } = await asPerson.auth.signOut({ scope: "local" });
console.log("  signOut         :", signOutErr ? signOutErr.message : "local session cleared (server-side revocation is Phase D's job)");
