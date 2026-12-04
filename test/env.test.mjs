import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveEnv, ENV_SECRET_FILES } from "../dist/env.js";

const fileFor = (name) => ENV_SECRET_FILES[name];

test("the environment wins over the secret file", () => {
  const value = resolveEnv("SUPABASE_URL", {
    env: { SUPABASE_URL: "https://from-env" },
    exists: () => true,
    read: () => "https://from-file\n",
  });
  assert.equal(value, "https://from-env");
});

test("falls back to this machine's secret file, trimmed", () => {
  // The device flow claimed the handoff and then failed here, because a plain
  // terminal has no SUPABASE_URL while opencode.json gives one to the server.
  const value = resolveEnv("SUPABASE_URL", {
    env: {},
    exists: (path) => path === fileFor("SUPABASE_URL"),
    read: () => "  https://from-file\n",
  });
  assert.equal(value, "https://from-file");
});

test("returns null rather than an empty string when neither has a value", () => {
  assert.equal(resolveEnv("SUPABASE_URL", { env: {}, exists: () => false }), null);
  assert.equal(resolveEnv("SUPABASE_URL", { env: {}, exists: () => true, read: () => "   " }), null);
});

test("an unknown name is not looked up in a guessed file", () => {
  assert.equal(resolveEnv("NOT_A_SECRET", { env: {}, exists: () => true, read: () => "x" }), null);
});

test("a read failure is a missing value, not a crash", () => {
  const value = resolveEnv("SUPABASE_ANON_KEY", {
    env: {},
    exists: () => true,
    read: () => {
      throw new Error("EACCES");
    },
  });
  assert.equal(value, null);
});
