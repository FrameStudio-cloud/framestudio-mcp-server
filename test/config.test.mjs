import { test } from "node:test";
import assert from "node:assert/strict";
import { projectValueFromSession } from "../dist/supabase.js";

/**
 * A person's session file carries the publishable project values so a new
 * machine needs nothing copied over. It must never be able to carry the service
 * key — that is the one credential a teammate must not have.
 */
const session = {
  access_token: "token",
  supabase_url: "https://project.supabase.co",
  supabase_anon_key: "publishable-key",
  keel_supabase_url: "https://keel.supabase.co",
  keel_supabase_anon_key: "keel-publishable-key",
  // A stale file from before this rule; it is ignored, not trusted.
  SUPABASE_SECRET_KEY: "sb_secret_should_not_be_used",
};

test("reads the project values a login stores", () => {
  assert.equal(projectValueFromSession(session, "SUPABASE_URL"), "https://project.supabase.co");
  assert.equal(projectValueFromSession(session, "SUPABASE_ANON_KEY"), "publishable-key");
  assert.equal(projectValueFromSession(session, "KEEL_SUPABASE_URL"), "https://keel.supabase.co");
  assert.equal(projectValueFromSession(session, "KEEL_SUPABASE_ANON_KEY"), "keel-publishable-key");
});

test("never reads a secret key out of a person's session", () => {
  assert.equal(projectValueFromSession(session, "SUPABASE_SECRET_KEY"), undefined);
  assert.equal(projectValueFromSession(session, "SUPABASE_SERVICE_ROLE_KEY"), undefined);
  assert.equal(projectValueFromSession(session, "KEEL_DOCS_ADMIN_TOKEN"), undefined);
});

test("an absent, blank or unknown value is undefined", () => {
  assert.equal(projectValueFromSession(null, "SUPABASE_URL"), undefined);
  assert.equal(projectValueFromSession({}, "SUPABASE_URL"), undefined);
  assert.equal(projectValueFromSession({ supabase_url: "   " }, "SUPABASE_URL"), undefined);
  assert.equal(projectValueFromSession(session, "NOT_A_KEY"), undefined);
});
