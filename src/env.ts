import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Where this machine keeps the FrameStudio Supabase values.
 *
 * ⚠️ THE CLI HAS TO READ THESE ITSELF. `opencode.json` supplies them to the MCP
 * server with `{file:~/.secrets/...}`, but a person running `fs-mcp login` in a
 * plain terminal has no such wrapper. Requiring the env var made the device
 * flow claim the handoff and then fail before writing the session — the browser
 * said "approved", the row said "claimed", and the session file never changed.
 */
export const ENV_SECRET_FILES: Record<string, string> = {
  SUPABASE_URL: join(homedir(), ".secrets", "fs-supabase-url"),
  SUPABASE_ANON_KEY: join(homedir(), ".secrets", "fs-supabase-anon-key"),
};

type EnvOptions = {
  env?: Record<string, string | undefined>;
  exists?: (path: string) => boolean;
  read?: (path: string, encoding: "utf8") => string;
};

/**
 * The project's publishable values, as a last resort.
 *
 * ⚠️ THESE ARE NOT SECRETS. The URL and the anon/publishable key are in the
 * dashboard's browser bundle; the Keel pair is in Keel's. They are here so a
 * machine with no env vars, no `~/.secrets` and a dashboard deployment that
 * has not picked up the connect change can still run `fs-mcp login` and start
 * the server. The connect endpoint's values (when deployed) and any local file
 * win over these, so rotating a key does not require a release once the
 * endpoint carries it.
 *
 * Never add a service/secret key here: a teammate's machine must not receive
 * one.
 */
export const DEFAULT_PROJECT_VALUES: Record<string, string> = {
  SUPABASE_URL: "https://sjhwllnhuozxeplpygnc.supabase.co",
  SUPABASE_ANON_KEY:
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InNqaHdsbG5odW96eGVwbHB5Z25jIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODI2NTI5MjQsImV4cCI6MjA5ODIyODkyNH0.FjQcgnyEaXfiT-kgxcbg9dXTAQXQXEhCyewEyQTrJg8",
  KEEL_SUPABASE_URL: "https://hmcowpwfefeeossztuem.supabase.co",
  KEEL_SUPABASE_ANON_KEY:
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImhtY293cHdmZWZlZW9zc3p0dWVtIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODE1OTU4NjUsImV4cCI6MjA5NzE3MTg2NX0.J4QwDvMVAyE7bJL_cUeTKRvlqLeU2CX0xeo5CElAoqI",
};

/**
 * The value from the environment first, then the machine's secret file, then
 * the package's publishable defaults. Returns null only for a name with none of
 * the three (which is how a secret key stays absent).
 */
export function resolveEnv(name: string, options: EnvOptions = {}): string | null {
  const env = options.env ?? process.env;
  const fromProcess = env[name];
  if (fromProcess) return fromProcess;

  const file = ENV_SECRET_FILES[name];
  if (file) {
    const exists = options.exists ?? existsSync;
    if (exists(file)) {
      try {
        const read = options.read ?? readFileSync;
        const value = String(read(file, "utf8")).trim();
        if (value) return value;
      } catch {
        /* fall through to the defaults */
      }
    }
  }

  return DEFAULT_PROJECT_VALUES[name] ?? null;
}
