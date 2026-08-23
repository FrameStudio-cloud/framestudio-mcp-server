import { createClient, SupabaseClient } from "@supabase/supabase-js";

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

export function getMainClient(): SupabaseClient {
  if (!_main) {
    _main = createClient(
      requireEnv("SUPABASE_URL"),
      requireEnv("SUPABASE_ANON_KEY")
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
