import { createClient, SupabaseClient } from "@supabase/supabase-js";
import { createHmac } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

function requireEnv(name: string): string {
  const val = process.env[name];
  if (!val) {
    throw new Error(
      `Missing required environment variable: ${name}. ` +
      `Set it in your opencode MCP config under "environment".`
    );
  }
  return val;
}

let _main: SupabaseClient | null = null;
let _keel: SupabaseClient | null = null;

function optionalEnv(name: string): string | undefined {
  const val = process.env[name];
  return val && val.trim() ? val.trim() : undefined;
}

export function getMainClient(): SupabaseClient {
  if (!_main) {
    // Prefer the secret API key (sb_secret_...): it bypasses RLS, which is
    // required because every user-owned table enforces `auth.uid() = user_id`
    // and this server holds no user session (publishable/anon key =>
    // auth.uid() is NULL => 0 rows, failed writes). The legacy service_role
    // JWT is accepted as a fallback. Either way, reads/writes stay scoped to
    // the dashboard owner via explicit `.eq("user_id", AUTH_USER_ID)` filters
    // in each tool.
    // Never expose this key to the browser — stdio server-side only.
    const secretKey = optionalEnv("SUPABASE_SECRET_KEY") ?? optionalEnv("SUPABASE_SERVICE_ROLE_KEY");
    if (!secretKey) {
      console.error(
        "[framestudio-mcp] Neither SUPABASE_SECRET_KEY nor SUPABASE_SERVICE_ROLE_KEY is set — falling back to anon key. " +
        "Reads on user-owned tables will return nothing and writes will fail RLS."
      );
    }
    _main = createClient(
      requireEnv("SUPABASE_URL"),
      secretKey ?? requireEnv("SUPABASE_ANON_KEY")
    );
  }
  return _main;
}

export function getKeelClient(): SupabaseClient {
  if (!_keel) {
    _keel = createClient(
      requireEnv("KEEL_SUPABASE_URL"),
      requireEnv("KEEL_SUPABASE_ANON_KEY"),
      {
        auth: {
          autoRefreshToken: false,
          persistSession: false,
          detectSessionInUrl: false,
        },
      }
    );
  }
  return _keel;
}

export function getKeelAdminToken(): string {
  return requireEnv("KEEL_DOCS_ADMIN_TOKEN");
}

// ── Owner-identity client (for tables with guards) ──────────────────────────
//
// `jobs` is protected by `jobs_guard()`, a trigger -- not an RLS policy -- and a
// trigger still runs for a request made with the secret key. That function
// decides who may edit by calling auth.uid(), which is NULL when there is no
// JWT, so every update fails with "You cannot change this job".
//
// The fix is to stop pretending: make the request *be* the owner, exactly as
// the browser does. We mint a short-lived HS256 JWT with `sub` = the dashboard
// owner and let RLS and the trigger read it. Two benefits beyond passing the
// guard:
//   - `workspace_id` and `number_seq` defaults resolve properly on insert,
//     instead of firing `current_workspace()` = null.
//   - What the tool is allowed to do becomes the same thing the UI is allowed
//     to do, so a tool can never quietly exceed the app's own rules.
//
// The signing secret is the project's legacy JWT secret (Project Settings ->
// API -> JWT Settings). It is read from, in order: SUPABASE_OWNER_JWT (a ready
// token), SUPABASE_JWT_SECRET, or ~/.secrets/fs-supabase-jwt-secret.

let _owner: { client: SupabaseClient; exp: number } | null = null;

function b64url(input: string): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function readJwtSecret(): string | undefined {
  const fromEnv = optionalEnv("SUPABASE_JWT_SECRET");
  if (fromEnv) return fromEnv;
  const file =
    optionalEnv("FS_JWT_SECRET_FILE") ??
    join(homedir(), ".secrets", "fs-supabase-jwt-secret");
  if (existsSync(file)) {
    const value = readFileSync(file, "utf8").trim();
    if (value) return value;
  }
  return undefined;
}

function signOwnerJwt(secret: string, sub: string, ttlSeconds: number): string {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = b64url(
    JSON.stringify({
      sub,
      role: "authenticated",
      aud: "authenticated",
      iss: "supabase",
      iat: now,
      exp: now + ttlSeconds,
    })
  );
  const signature = createHmac("sha256", secret)
    .update(`${header}.${payload}`)
    .digest("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return `${header}.${payload}.${signature}`;
}

const OWNER_JWT_TTL = 60 * 60 * 12;

/**
 * A client that acts as the dashboard owner: RLS and triggers see a real
 * user, so guarded tables can be written the same way the UI writes them.
 * Throws with setup instructions when no signing secret is configured.
 */
export function getOwnerClient(ownerUserId: string): SupabaseClient {
  if (_owner && _owner.exp - 300 > Math.floor(Date.now() / 1000)) {
    return _owner.client;
  }

  const readyJwt = optionalEnv("SUPABASE_OWNER_JWT");
  const secret = readJwtSecret();
  const token =
    readyJwt ?? (secret ? signOwnerJwt(secret, ownerUserId, OWNER_JWT_TTL) : undefined);

  if (!token) {
    throw new Error(
      "This tool writes a guarded table, so it must act as a real user. " +
        "Add the project's JWT secret (Supabase -> Project Settings -> API -> JWT Settings -> JWT Secret) " +
        "to ~/.secrets/fs-supabase-jwt-secret, or set SUPABASE_JWT_SECRET / SUPABASE_OWNER_JWT. " +
        "Reads keep working without it; only the tools that act on your behalf - job writes and publishing prices - need it."
    );
  }

  const exp = (() => {
    try {
      const [, payload] = token.split(".");
      const decoded = JSON.parse(Buffer.from(payload, "base64").toString("utf8"));
      return typeof decoded.exp === "number" ? decoded.exp : Math.floor(Date.now() / 1000) + 300;
    } catch {
      return Math.floor(Date.now() / 1000) + 300;
    }
  })();

  const client = createClient(requireEnv("SUPABASE_URL"), token, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  _owner = { client, exp };
  return client;
}
