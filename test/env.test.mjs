import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveEnv, ENV_SECRET_FILES, DEFAULT_PROJECT_VALUES } from "../dist/env.js";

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

test("falls back to the package's publishable defaults on a fresh machine", () => {
  // No env, no ~/.secrets: the login and the server still have a project to
  // talk to. These values are in the dashboard bundle and are not secrets.
  assert.equal(
    resolveEnv("SUPABASE_URL", { env: {}, exists: () => false }),
    DEFAULT_PROJECT_VALUES.SUPABASE_URL
  );
  assert.equal(
    resolveEnv("SUPABASE_ANON_KEY", { env: {}, exists: () => false }),
    DEFAULT_PROJECT_VALUES.SUPABASE_ANON_KEY
  );
});

test("a blank file falls through to the default rather than an empty string", () => {
  assert.equal(
    resolveEnv("SUPABASE_URL", { env: {}, exists: () => true, read: () => "   " }),
    DEFAULT_PROJECT_VALUES.SUPABASE_URL
  );
});

test("never defaults a secret, and unknown names stay missing", () => {
  for (const name of ["SUPABASE_SECRET_KEY", "SUPABASE_SERVICE_ROLE_KEY", "KEEL_DOCS_ADMIN_TOKEN"]) {
    assert.equal(resolveEnv(name, { env: {}, exists: () => false }), null);
  }
  assert.equal(resolveEnv("NOT_A_SECRET", { env: {}, exists: () => false }), null);
});

test("the shipped defaults contain publishable keys only", () => {
  for (const name of Object.keys(DEFAULT_PROJECT_VALUES)) {
    assert.ok(!/SECRET|SERVICE_ROLE|ADMIN_TOKEN/.test(name), `${name} must not be a default`);
  }
});

test("a read failure is a missing value, not a crash", () => {
  const value = resolveEnv("SUPABASE_ANON_KEY", {
    env: {},
    exists: () => true,
    read: () => {
      throw new Error("EACCES");
    },
  });
  // It falls through to the publishable default rather than throwing.
  assert.equal(value, DEFAULT_PROJECT_VALUES.SUPABASE_ANON_KEY);
});
