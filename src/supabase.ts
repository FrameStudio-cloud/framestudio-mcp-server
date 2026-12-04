import { createClient, SupabaseClient } from "@supabase/supabase-js";
import { createHmac } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { AUTH_USER_ID } from "./utils.js";
import { DEFAULT_PROJECT_VALUES } from "./env.js";

const SESSION_CONFIG_FIELDS: Record<string, string> = {
  SUPABASE_URL: "supabase_url",
  SUPABASE_ANON_KEY: "supabase_anon_key",
  KEEL_SUPABASE_URL: "keel_supabase_url",
  KEEL_SUPABASE_ANON_KEY: "keel_supabase_anon_key",
};

/**
 * The project value a session file carries for `name`, or undefined.
 *
 * Pure and exported so the contract can be tested without a file: this map must
 * never contain a secret key name. The service key is an owner/deployment
 * secret and has no business in a person's session.
 */
export function projectValueFromSession(
  file: Record<string, unknown> | null | undefined,
  name: string
): string | undefined {
  const field = SESSION_CONFIG_FIELDS[name];
  if (!field || !file) return undefined;
  const value = file[field];
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
}

/**
 * A project value stored beside the session by `fs-mcp login`.
 *
 * ⚠️ A NEW MACHINE HAS NO ENV VARS. The login fetches these publishable values
 * from the dashboard (they are in its browser bundle anyway) and writes them
 * here, so the server can start with no files to copy. The service key is never
 * stored this way.
 */
function sessionConfig(name: string): string | undefined {
  const path = sessionFilePath();
  if (!path) return undefined;
  return projectValueFromSession(
    readSessionFile(path) as Record<string, unknown> | null,
    name
  );
}

function requireEnv(name: string): string {
  const val = process.env[name] ?? sessionConfig(name) ?? DEFAULT_PROJECT_VALUES[name];
  if (!val) {
    throw new Error(
      `Missing ${name}. Run \`fs-mcp login\` to fetch it with the session, ` +
      `or set it in the MCP config under "environment".`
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
      // A person's session is the normal path (getDb prefers it). Reaching this
      // with neither is a misconfigured machine, and a silent anon client would
      // return empty reads that look like "no data" forever.
      throw new Error(
        "[framestudio-mcp] No service key and no signed-in session. Run `fs-mcp login`, " +
        "or set SUPABASE_SECRET_KEY for a shared service account."
      );
    }
    _main = createClient(requireEnv("SUPABASE_URL"), secretKey);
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

// ── Per-person sessions ─────────────────────────────────────────────────────
//
// `fs-mcp login` (see docs/mcp-v2-plan.md §5.6) ends with a GoTrue session for
// the person who consented in the browser. It is written here, and this server
// simply uses it: the access token goes to PostgREST, the refresh token keeps it
// alive. Same mechanism as the email/password branch, different bootstrap — and
// the person is real, so RLS, jobs_guard() and attribution follow them.

type SessionFile = {
  email?: string;
  access_token: string;
  refresh_token?: string;
  expires_at?: number;
  /** The mcp_connections row this session came from, so revocation can be asked about. */
  connection_id?: string;
  /** Publishable project values fetched by the login. Never the service key. */
  supabase_url?: string;
  supabase_anon_key?: string;
  keel_supabase_url?: string;
  keel_supabase_anon_key?: string;
};

function sessionFilePath(): string | null {
  const explicit = optionalEnv("FS_MCP_SESSION_FILE");
  if (explicit) return explicit;
  const fallback = join(homedir(), ".secrets", "framestudio-mcp.json");
  return existsSync(fallback) ? fallback : null;
}

function readSessionFile(path: string): SessionFile | null {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as SessionFile;
    return parsed?.access_token ? parsed : null;
  } catch {
    return null;
  }
}

/** Persist refreshed tokens, or the file goes stale an hour after login. */
function writeSessionFile(path: string, session: SessionFile): void {
  try {
    writeFileSync(path, JSON.stringify(session, null, 2), { mode: 0o600 });
  } catch (error) {
    console.error(`[framestudio-mcp] could not update ${path}: ${String(error)}`);
  }
}

/** Shared tail for every identity path: build the client, preflight, cache. */
async function adoptSession(
  url: string,
  anonKey: string,
  accessToken: string,
  expiresAt: number,
  who: string,
  sub: string
): Promise<SupabaseClient> {
  const client = createClient(url, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
  });

  // Two states make every write fail with an opaque database error, and both are
  // worth naming once at connection instead of once per tool call.
  const { data: access } = await client.rpc("get_my_access");
  if (access && typeof access === "object") {
    const a = access as { status?: string; mustChangePassword?: boolean };
    if (a.mustChangePassword) {
      throw new Error(
        `The MCP account (${who}) is still on its temporary password, so the database ` +
          `returns no capabilities and refuses every write. Sign in as that account once and set a new password.`
      );
    }
    if (a.status && a.status !== "active") {
      throw new Error(
        `The MCP account (${who}) is '${a.status}', so it holds no capabilities. ` +
          `Reactivate it on /team before writing through the MCP.`
      );
    }
  }

  _actor = { client, exp: expiresAt, who, sub };
  return client;
}

/**
 * The client every guarded write must use: a client that *is* a real person, so
 * RLS policies and triggers (`jobs_guard()`, `enforce_publish_cap()`,
 * `publish_pricing()`) see an `auth.uid()` and decide as they do for the UI.
 *
 * Three ways to become that person, in order of preference:
 *
 *  0. **A session file (`~/.secrets/framestudio-mcp.json`).** What `fs-mcp login`
 *     produces: an access token plus a refresh token for the person who
 *     consented. This is the only path where two people using the MCP are
 *     actually two people, so it wins when present.
 *
 *  1. **FS_MCP_EMAIL + FS_MCP_PASSWORD.** Sign in through GoTrue with the anon
 *     key, exactly as the dashboard does. No shared secret; writes attributed to
 *     that account. This is the service/automation identity today.
 *
 *  2. **A minted owner token (SUPABASE_JWT_SECRET / SUPABASE_OWNER_JWT).** The
 *     previous behaviour, kept so an existing setup keeps working. It requires
 *     the project's legacy HS256 secret, which can mint *any* user, so it is a
 *     fallback and not the plan — see docs/mcp-v2-plan.md §5.6.
 *
 * With none configured, this throws a message naming the fix. Silently writing as
 * `service_role` is not an option: a trigger reads `auth.uid()`, and NULL means
 * "no permission", not "the owner".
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

  // ── 0. a per-person session file ─────────────────────────────────────────
  const path = sessionFilePath();
  const stored = path ? readSessionFile(path) : null;
  if (path && stored) {
    const auth = createClient(url, anonKey, { auth: sessionAuth });
    let session = {
      access_token: stored.access_token,
      refresh_token: stored.refresh_token,
      expires_at: stored.expires_at,
    };

    const runningOut = !session.expires_at || session.expires_at - 120 < now;
    if (runningOut && session.refresh_token) {
      // GoTrue rotates the refresh token on use; if this file is shared between
      // machines they will log each other out. One file per install.
      const { data, error } = await auth.auth.refreshSession({
        refresh_token: session.refresh_token,
      });
      if (error || !data.session) {
        throw new Error(
          `The saved MCP session (${stored.email ?? "unknown account"}) could not be refreshed: ` +
            `${error?.message ?? "no session"}. Run \`fs-mcp login\` again to reconnect.`
        );
      }
      session = {
        access_token: data.session.access_token,
        refresh_token: data.session.refresh_token,
        expires_at: data.session.expires_at,
      };
      if (path) {
        // ⚠️ Spread the stored file: the publishable project values and the
        // connection id are part of it, and a token refresh is not a re-login.
        writeSessionFile(path, { ...stored, ...session });
      }
    }

    // A refresh token keeps refreshing directly against GoTrue, so "disconnect
    // this machine" can only mean "our client stops". Ask the dashboard once per
    // process whether this connection is still approved. A network failure must
    // not break a working session; an explicit "no" must.
    if (stored.connection_id) {
      const origin = (optionalEnv("FS_CONNECT_URL") ?? "https://framestudio-dashboard.vercel.app").replace(/\/$/, "");
      try {
        const response = await fetch(`${origin}/api/mcp-connect`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${session.access_token}`,
          },
          body: JSON.stringify({ action: "heartbeat", id: stored.connection_id }),
          signal: AbortSignal.timeout(5000),
        });
        if (response.ok) {
          const { active } = (await response.json()) as { active?: boolean };
          if (active === false) {
            throw new Error(
              `This machine was disconnected from the dashboard (${stored.email ?? "unknown account"}). ` +
                `Run \`fs-mcp login\` to reconnect.`
            );
          }
        }
      } catch (error) {
        if (error instanceof Error && /disconnected from the dashboard/.test(error.message)) throw error;
        // Offline, or the dashboard is down: keep working with what we have.
      }
    }

    return adoptSession(
      url,
      anonKey,
      session.access_token,
      session.expires_at ?? now + 3600,
      stored.email ?? "saved session",
      (() => {
        try {
          const [, payload] = session.access_token.split(".");
          const decoded = JSON.parse(Buffer.from(payload, "base64").toString("utf8"));
          return typeof decoded.sub === "string" ? decoded.sub : AUTH_USER_ID;
        } catch {
          return AUTH_USER_ID;
        }
      })()
    );
  }
  // ── 1. the service/automation account ────────────────────────────────────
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
    return adoptSession(
      url,
      anonKey,
      data.session.access_token,
      data.session.expires_at ?? now + 3600,
      email,
      data.session.user.id
    );
  }

  // ── 2. a minted token, kept for old setups ───────────────────────────────
  const readyJwt = optionalEnv("SUPABASE_OWNER_JWT");
  const secret = readJwtSecret();
  const token =
    readyJwt ?? (secret ? signOwnerJwt(secret, AUTH_USER_ID, OWNER_JWT_TTL) : undefined);

  if (!token) {
    throw new Error(
      "This tool writes a guarded table, so it must act as a real person. " +
        "Run `fs-mcp login` to connect your account, or set FS_MCP_EMAIL and FS_MCP_PASSWORD " +
        "for a service account (invite it on /team, then put both in ~/.secrets and in the opencode MCP config). " +
        "Reads keep working without them; jobs, publishing and prices do not."
    );
  }

  return adoptSession(
    url,
    anonKey,
    token,
    jwtExpiry(token) ?? now + 300,
    "minted owner token",
    (() => {
      try {
        const [, payload] = token.split(".");
        const decoded = JSON.parse(Buffer.from(payload, "base64").toString("utf8"));
        return typeof decoded.sub === "string" ? decoded.sub : AUTH_USER_ID;
      } catch {
        return AUTH_USER_ID;
      }
    })()
  );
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
  // A person's session wins: it is the only identity that can tell one human
  // from another, and RLS needs it to.
  if (sessionFilePath() || (optionalEnv("FS_MCP_EMAIL") && optionalEnv("FS_MCP_PASSWORD"))) {
    return getActorClient();
  }
  return getMainClient();
}

/** Who is acting: the signed-in account's id, for attribution columns. */
export async function actorId(): Promise<string> {
  if (sessionFilePath() || (optionalEnv("FS_MCP_EMAIL") && optionalEnv("FS_MCP_PASSWORD"))) {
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
