#!/usr/bin/env node

/**
 * `fs-mcp` — connect this machine to a FrameStudio account.
 *
 *   fs-mcp login     sign in as a person, and save a session for the MCP server
 *   fs-mcp status    who am I acting as, how many capabilities, when it expires
 *   fs-mcp logout    forget the session on this machine
 *
 * The file it writes (`~/.secrets/framestudio-mcp.json`) is a real GoTrue session
 * for that person: `auth.uid()` is them, so RLS, `jobs_guard()` and attribution
 * all follow. The MCP server prefers it over the shared service account.
 *
 * This is the password login. The browser consent flow (device authorisation)
 * writes the same file and is the upgrade — the file format will not change.
 */
import { createClient } from "@supabase/supabase-js";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { ENV_SECRET_FILES, resolveEnv } from "./env.js";

const SESSION_FILE =
  process.env.FS_MCP_SESSION_FILE ?? join(homedir(), ".secrets", "framestudio-mcp.json");

/**
 * Where the dashboard lives. The connect endpoints are /api/mcp-connect there.
 *
 * ⚠️ NOT `framestudio.co.ke`: that is the marketing site, and its catch-all
 * rewrite answers every path with index.html — a POST to `/api/mcp-connect`
 * there returns 405, which looks like a broken endpoint. The dashboard is its
 * own deployment. Override with FS_CONNECT_URL if the domain changes.
 */
const CONNECT_URL = (process.env.FS_CONNECT_URL ?? "https://framestudio-dashboard.vercel.app").replace(/\/$/, "");

const auth = (url: string) => ({
  autoRefreshToken: false,
  persistSession: false,
  detectSessionInUrl: false,
  ...(url ? {} : {}),
});

function openBrowser(url: string): void {
  if (process.argv.includes("--no-browser")) return;
  const command =
    process.platform === "win32" ? `start "" "${url}"` : process.platform === "darwin" ? `open "${url}"` : `xdg-open "${url}"`;
  try {
    spawn(command, { shell: true, stdio: "ignore", detached: true }).unref();
  } catch {
    // The URL is printed either way; opening is a convenience.
  }
}

type SavedSession = {
  email?: string;
  access_token: string;
  refresh_token?: string;
  expires_at?: number;
  /** Which authorisation this session belongs to, so the server can heartbeat it. */
  connection_id?: string;
  /**
   * Publishable project values returned by the connect endpoint, stored beside
   * the session so a fresh machine needs no env vars or key files. Never the
   * service key.
   */
  supabase_url?: string;
  supabase_anon_key?: string;
  keel_supabase_url?: string;
  keel_supabase_anon_key?: string;
};

/** Shape of what /api/mcp-connect returns. */
type StartResponse = {
  deviceCode?: string;
  userCode?: string;
  verifyUrl?: string;
  connectionId?: string;
  supabaseUrl?: string;
  supabaseAnonKey?: string;
  keelSupabaseUrl?: string;
  keelSupabaseAnonKey?: string;
  error?: string;
};
type PollResponse = {
  status?: string;
  handoff?: string;
  connectionId?: string;
};

/**
 * The device flow: the CLI never sees a password, and the person approves in a
 * browser where they are already signed in.
 */
async function loginWithBrowser(): Promise<void> {
  const label = `${hostname()}`.replace(/[^\w .:@-]/g, "").slice(0, 60) || "unknown client";

  const startRes = await fetch(`${CONNECT_URL}/api/mcp-connect`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "start", clientLabel: label }),
  });
  const start = (await startRes.json().catch(() => ({}))) as StartResponse;
  if (!startRes.ok || !start.deviceCode) {
    console.error(`\nCould not start the login: ${start.error ?? startRes.status}`);
    console.error(`(checked ${CONNECT_URL}/api/mcp-connect)`);
    if (startRes.status === 405) {
      console.error(
        "That address is not the dashboard (it answered 405). Set FS_CONNECT_URL to the dashboard deployment, e.g. https://framestudio-dashboard.vercel.app"
      );
    }
    process.exit(1);
  }

  console.log("\nAuthorise this machine in your browser.");
  console.log(`\n  ${start.verifyUrl}\n`);
  console.log(`  code: ${start.userCode}   (expires in 10 minutes)`);
  openBrowser(start.verifyUrl ?? "");
  console.log("\nWaiting for approval…");

  const deadline = Date.now() + 10 * 60 * 1000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 2000));
    const pollRes = await fetch(
      `${CONNECT_URL}/api/mcp-connect?device=${encodeURIComponent(start.deviceCode)}`
    );
    const poll = (await pollRes.json().catch(() => ({}))) as PollResponse;

    if (poll.status === "pending") continue;
    if (poll.status === "expired") {
      console.error("\nThat code expired. Run `fs-mcp login` again.");
      process.exit(1);
    }
    if (poll.status === "revoked") {
      console.error("\nThe request was cancelled in the dashboard.");
      process.exit(1);
    }
    if (poll.status !== "approved" || !poll.handoff) continue;

    // The handoff is a one-time token for the person who approved. Exchange it
    // for a real session: this is what makes `auth.uid()` them.
    //
    // ⚠️ THE PROJECT VALUES COME FROM THE ENDPOINT. They are publishable (the
    // dashboard ships them in its own bundle), so a fresh machine can log in
    // with nothing copied over. Older servers that omit them fall back to the
    // machine's files.
    const supabaseUrl = start.supabaseUrl ?? env("SUPABASE_URL");
    const supabaseAnonKey = start.supabaseAnonKey ?? env("SUPABASE_ANON_KEY");

    const { data, error } = await createClient(supabaseUrl, supabaseAnonKey, {
      auth: auth(supabaseUrl),
    }).auth.verifyOtp({ token_hash: poll.handoff, type: "magiclink" });

    if (error || !data.session) {
      console.error(`\nThe handoff could not be exchanged: ${error?.message ?? "no session"}`);
      process.exit(1);
    }

    writeSession({
      email: data.session.user.email,
      access_token: data.session.access_token,
      refresh_token: data.session.refresh_token,
      expires_at: data.session.expires_at,
      connection_id: poll.connectionId,
      supabase_url: supabaseUrl,
      supabase_anon_key: supabaseAnonKey,
      ...(start.keelSupabaseUrl && start.keelSupabaseAnonKey
        ? {
            keel_supabase_url: start.keelSupabaseUrl,
            keel_supabase_anon_key: start.keelSupabaseAnonKey,
          }
        : {}),
    });

    console.log(`\nConnected. Session saved to ${SESSION_FILE}`);
    await describe(data.session.access_token, { url: supabaseUrl, anonKey: supabaseAnonKey });
    console.log("\nThe MCP server now acts as you. Restart opencode to pick it up.");
    return;
  }

  console.error("\nTimed out waiting for approval. Run `fs-mcp login` again.");
  process.exit(1);
}

function env(name: string): string {
  const value = resolveEnv(name);
  if (!value) {
    console.error(
      `Missing ${name}. Set it in the environment, or save it to the machine's secret file:\n` +
        `  ${ENV_SECRET_FILES[name] ?? "~/.secrets"}\n` +
        `(opencode.json reads the same file for the MCP server.)`
    );
    process.exit(1);
  }
  return value;
}

/** Read a line without echoing it. */
function promptHidden(question: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    const onData = (char: Buffer) => {
      if (char.toString() === "\n" || char.toString() === "\r") return;
      // rewrite the prompt so the typed characters are not shown
      process.stdout.write(`\r${question}${" ".repeat(40)}\r${question}`);
    };
    process.stdin.on("data", onData);
    rl.question(question, (answer) => {
      process.stdin.off("data", onData);
      rl.close();
      process.stdout.write("\n");
      resolve(answer.trim());
    });
  });
}

async function readPassword(): Promise<string> {
  const flag = process.argv.find((a) => a.startsWith("--password="));
  if (flag) return flag.slice("--password=".length);
  // Piped input, for scripts and CI: `echo "$PW" | fs-mcp login --email me@…`
  if (!process.stdin.isTTY) {
    const piped = readFileSync(0, "utf8").trim();
    if (piped) return piped;
  }
  return promptHidden("Password: ");
}

function readEmail(): string {
  const flag = process.argv.find((a) => a.startsWith("--email="));
  if (flag) return flag.slice("--email=".length);
  if (process.env.FS_MCP_EMAIL) return process.env.FS_MCP_EMAIL;
  console.error("Pass --email=you@example.com (or set FS_MCP_EMAIL).");
  process.exit(1);
}

function writeSession(session: SavedSession): void {
  // A fresh machine may not have ~/.secrets yet; writing the file is not the
  // moment to discover that.
  mkdirSync(dirname(SESSION_FILE), { recursive: true });
  writeFileSync(SESSION_FILE, JSON.stringify(session, null, 2), { mode: 0o600 });
}

function readSession(): SavedSession | null {
  if (!existsSync(SESSION_FILE)) return null;
  try {
    const parsed = JSON.parse(readFileSync(SESSION_FILE, "utf8")) as SavedSession;
    return parsed?.access_token ? parsed : null;
  } catch {
    return null;
  }
}

async function describe(
  accessToken: string,
  config?: { url: string; anonKey: string }
): Promise<void> {
  const url = config?.url ?? env("SUPABASE_URL");
  const anonKey = config?.anonKey ?? env("SUPABASE_ANON_KEY");
  const client = createClient(url, anonKey, {
    auth: auth(url),
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
  });
  const { data: access, error } = await client.rpc("get_my_access");
  const { data: user } = await client.auth.getUser();
  if (error) {
    console.log(`  capabilities : unreadable (${error.message})`);
    return;
  }
  const caps: string[] = (access as { permissions?: string[] })?.permissions ?? [];
  console.log(`  account      : ${user?.user?.email ?? "unknown"}`);
  console.log(`  acting as    : ${(access as { name?: string })?.name ?? "?"} (${(access as { roleName?: string })?.roleName ?? "?"})`);
  console.log(`  workspace    : ${(access as { workspaceId?: string })?.workspaceId ?? "?"}`);
  console.log(`  capabilities : ${caps.includes("*") ? "all (*)" : `${caps.length}`}`);
  if (caps.length && !caps.includes("*")) {
    console.log(`                 ${caps.slice(0, 6).join(", ")}${caps.length > 6 ? " …" : ""}`);
  }
}

async function login(): Promise<void> {
  // Browser by default — the device flow. Password only when asked for, because
  // "stdin is not a TTY" is true for launchers, editors and CI, and none of those
  // mean "I want to type a password".
  const wantsPassword =
    process.argv.some((a) => a.startsWith("--password=")) || process.argv.includes("--password-stdin");
  if (!wantsPassword) {
    await loginWithBrowser();
    return;
  }

  const email = readEmail();
  const password = await readPassword();

  const url = env("SUPABASE_URL");
  const anonKey = env("SUPABASE_ANON_KEY");
  const client = createClient(url, anonKey, { auth: auth(url) });
  const { data, error } = await client.auth.signInWithPassword({ email, password });
  if (error || !data.session) {
    console.error(`\nSign-in failed: ${error?.message ?? "no session returned"}`);
    process.exit(1);
  }

  // Refuse to save a session that cannot do anything: both states are silent
  // otherwise, and the server would look broken rather than say why.
  const { data: access } = await client.rpc("get_my_access");
  const a = (access ?? {}) as { status?: string; mustChangePassword?: boolean };
  if (a.mustChangePassword) {
    console.error(
      "\nThis account is still on its temporary password, so the database returns no capabilities.\n" +
        "Sign in to the dashboard once and set your own password, then try again."
    );
    process.exit(1);
  }
  if (a.status && a.status !== "active") {
    console.error(`\nThis account is '${a.status}', so it holds no capabilities. Ask the owner to reactivate it.`);
    process.exit(1);
  }

  writeSession({
    email,
    access_token: data.session.access_token,
    refresh_token: data.session.refresh_token,
    expires_at: data.session.expires_at,
    supabase_url: url,
    supabase_anon_key: anonKey,
  });

  console.log(`\nConnected. Session saved to ${SESSION_FILE}`);
  await describe(data.session.access_token, { url, anonKey });
  console.log("\nThe MCP server now acts as you, not as the shared bot. Restart opencode to pick it up.");
}

async function status(): Promise<void> {
  const saved = readSession();
  if (!saved) {
    console.log(`Not connected. Run: fs-mcp login --email=you@example.com`);
    console.log(`(looked for ${SESSION_FILE})`);
    return;
  }

  let token = saved.access_token;
  const now = Math.floor(Date.now() / 1000);
  const stale = !saved.expires_at || saved.expires_at - 60 < now;
  const url = saved.supabase_url ?? env("SUPABASE_URL");
  const anonKey = saved.supabase_anon_key ?? env("SUPABASE_ANON_KEY");
  if (stale && saved.refresh_token) {
    const { data, error } = await createClient(url, anonKey, { auth: auth(url) }).auth.refreshSession({
      refresh_token: saved.refresh_token,
    });
    if (error || !data.session) {
      console.log(`Session expired and could not be refreshed (${error?.message ?? "no session"}). Run: fs-mcp login`);
      return;
    }
    token = data.session.access_token;
    // ⚠️ Spread the saved session: the publishable project values and the
    // connection id live in this file too, and a refresh is not a re-login.
    writeSession({
      ...saved,
      access_token: data.session.access_token,
      refresh_token: data.session.refresh_token,
      expires_at: data.session.expires_at,
    });
  }

  console.log(`Session file : ${SESSION_FILE}`);
  console.log(`Expires      : ${saved.expires_at ? new Date(saved.expires_at * 1000).toISOString() : "unknown"}${stale ? " (refreshed just now)" : ""}`);
  await describe(token, { url, anonKey });
}

async function logout(): Promise<void> {
  const saved = readSession();
  if (!saved) {
    console.log("Not connected — nothing to forget.");
    return;
  }
  // Local first: a failure to reach the server must not leave the file behind.
  unlinkSync(SESSION_FILE);
  console.log(`Removed ${SESSION_FILE}.`);

  try {
    const url = env("SUPABASE_URL");
    const client = createClient(url, env("SUPABASE_ANON_KEY"), {
      auth: auth(url),
      global: { headers: { Authorization: `Bearer ${saved.access_token}` } },
    });
    await client.auth.signOut({ scope: "local" });
    console.log("Session revoked on the server too.");
  } catch {
    console.log("Could not reach the server; the token will expire on its own within the hour.");
  }
}

const command = process.argv[2];
switch (command) {
  case "login":
    await login();
    break;
  case "status":
    await status();
    break;
  case "logout":
    await logout();
    break;
  default:
    console.log(
      `fs-mcp — connect this machine to a FrameStudio account\n\n` +
        `  fs-mcp login --email=you@example.com    sign in and save a session\n` +
        `  fs-mcp status                          who am I acting as\n` +
        `  fs-mcp logout                          forget the session here\n\n` +
        `The MCP server uses this session instead of the shared service account, so\n` +
        `writes are attributed to you and your capabilities decide what is allowed.`
    );
}
