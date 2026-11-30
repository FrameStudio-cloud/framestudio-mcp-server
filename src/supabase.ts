import { createClient, SupabaseClient } from "@supabase/supabase-js";
import { createHmac } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { AUTH_USER_ID } from "./utils.js";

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

export type Db = SupabaseClient;

/**
 * The dashboard owner's id, for the few tables whose RLS is
 * `auth.uid() = user_id` — personal records (to-dos, notifications, timers)
 * that a proxy identity can never satisfy. Workspace-scoped tables must not
 * use this: they resolve the workspace from the session.
 */
export const ownerId: string = AUTH_USER_ID;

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

let _actor: { client: SupabaseClient; exp: number; who: string; sub: string } | null = null;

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

/** `exp` from a token, without verifying it — PostgREST verifies, not us. */
function jwtExpiry(token: string): number | null {
  try {
    const [, payload] = token.split(".");
    const decoded = JSON.parse(Buffer.from(payload, "base64").toString("utf8"));
    return typeof decoded.exp === "number" ? decoded.exp : null;
  } catch {
    return null;
  }
}

/**
 * The client every guarded write must use: a client that *is* a real person, so
 * RLS policies and triggers (`jobs_guard()`, `enforce_publish_cap()`,
 * `publish_pricing()`) see an `auth.uid()` and decide as they do for the UI.
 *
 * Two ways to become that person, in order of preference:
 *
 *  1. **A real session (FS_MCP_EMAIL + FS_MCP_PASSWORD).** Sign in through GoTrue
 *     with the anon key, exactly as the dashboard does, and send that access
 *     token. No shared secret is held anywhere, writes are attributed to the
 *     account that made them, and the token expires like any other session.
 *
 *  2. **A minted owner token (SUPABASE_JWT_SECRET / SUPABASE_OWNER_JWT).** The
 *     previous behaviour, kept so an existing setup keeps working. It requires
 *     the project's legacy HS256 secret, which can mint *any* user, so it is a
 *     fallback and not the plan — see docs/mcp-v2-plan.md §5.6.
 *
 * With neither configured, this throws a message naming the fix. Silently
 * writing as `service_role` is not an option: a trigger reads `auth.uid()`, and
 * NULL means "no permission", not "the owner".
 */
export async function getActorClient(): Promise<SupabaseClient> {
  const now = Math.floor(Date.now() / 1000);
  if (_actor && _actor.exp - 120 > now) return _actor.client;

  const url = requireEnv("SUPABASE_URL");
  const anonKey = requireEnv("SUPABASE_ANON_KEY");
  const sessionAuth = {
    autoRefreshToken: false,
    persistSession: false,
    detectSessionInUrl: false,
  } as const;

  const email = optionalEnv("FS_MCP_EMAIL");
  const password = optionalEnv("FS_MCP_PASSWORD");

  if (email && password) {
    const auth = createClient(url, anonKey, { auth: sessionAuth });
    const { data, error } = await auth.auth.signInWithPassword({ email, password });
    if (error || !data.session) {
      throw new Error(
        `Could not sign in as ${email}: ${error?.message ?? "no session returned"}. ` +
          `Check FS_MCP_EMAIL / FS_MCP_PASSWORD, and that the account still exists (a suspended member keeps the login but loses every capability).`
      );
    }

    const token = data.session.access_token;
    const client = createClient(url, anonKey, {
      auth: sessionAuth,
      global: { headers: { Authorization: `Bearer ${token}` } },
    });

    // Two states make every write fail with an opaque database error, and both
    // are worth naming once at sign-in instead of once per tool call.
    const { data: access } = await client.rpc("get_my_access");
    if (access && typeof access === "object") {
      const a = access as { status?: string; mustChangePassword?: boolean };
      if (a.mustChangePassword) {
        throw new Error(
          `The MCP account (${email}) is still on its temporary password, so the database ` +
            `returns no capabilities and refuses every write. Sign in as that account once and set a new password.`
        );
      }
      if (a.status && a.status !== "active") {
        throw new Error(
          `The MCP account (${email}) is '${a.status}', so it holds no capabilities. ` +
            `Reactivate it on /team before writing through the MCP.`
        );
      }
    }

    _actor = {
      client,
      exp: data.session.expires_at ?? now + 3600,
      who: email,
      sub: data.session.user.id,
    };
    return client;
  }

  const readyJwt = optionalEnv("SUPABASE_OWNER_JWT");
  const secret = readJwtSecret();
  const token =
    readyJwt ?? (secret ? signOwnerJwt(secret, AUTH_USER_ID, OWNER_JWT_TTL) : undefined);

  if (!token) {
    throw new Error(
      "This tool writes a guarded table, so it must act as a real person. " +
        "Set FS_MCP_EMAIL and FS_MCP_PASSWORD for the account the MCP should act as " +
        "(invite it on /team, then put both in ~/.secrets and in the opencode MCP config). " +
        "Reads keep working without them; jobs, publishing and prices do not."
    );
  }

  const client = createClient(url, token, {
    auth: sessionAuth,
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  _actor = {
    client,
    exp: jwtExpiry(token) ?? now + 300,
    who: "owner JWT",
    sub: (() => {
      try {
        const [, payload] = token.split(".");
        const decoded = JSON.parse(Buffer.from(payload, "base64").toString("utf8"));
        return typeof decoded.sub === "string" ? decoded.sub : AUTH_USER_ID;
      } catch {
        return AUTH_USER_ID;
      }
    })(),
  };
  return client;
}

/**
 * The database client every tool should use.
 *
 * When the MCP has a real identity (`FS_MCP_EMAIL` + `FS_MCP_PASSWORD`) this is
 * that person's session, so **RLS scopes every row itself** and a tool does not
 * need to remember `.eq("workspace_id", …)`. That is the whole point: a tool
 * that forgets a filter is still correct, because the database applies one.
 *
 * Without credentials it falls back to the service key so reads keep working —
 * guarded writes still refuse, with a message naming the fix.
 */
export async function getDb(): Promise<SupabaseClient> {
  if (optionalEnv("FS_MCP_EMAIL") && optionalEnv("FS_MCP_PASSWORD")) {
    return getActorClient();
  }
  return getMainClient();
}

/** Who is acting: the signed-in account's id, for attribution columns. */
export async function actorId(): Promise<string> {
  if (optionalEnv("FS_MCP_EMAIL") && optionalEnv("FS_MCP_PASSWORD")) {
    await getActorClient();
  } else if (!_actor) {
    try {
      await getActorClient();
    } catch {
      return AUTH_USER_ID;
    }
  }
  return _actor?.sub ?? AUTH_USER_ID;
}
