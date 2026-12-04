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
 * The value from the environment first, then the machine's secret file.
 * Returns null when neither has it, so the caller can print one clear error.
 */
export function resolveEnv(name: string, options: EnvOptions = {}): string | null {
  const env = options.env ?? process.env;
  const fromProcess = env[name];
  if (fromProcess) return fromProcess;

  const file = ENV_SECRET_FILES[name];
  if (!file) return null;

  const exists = options.exists ?? existsSync;
  if (!exists(file)) return null;

  try {
    const read = options.read ?? readFileSync;
    const value = String(read(file, "utf8")).trim();
    return value || null;
  } catch {
    return null;
  }
}
