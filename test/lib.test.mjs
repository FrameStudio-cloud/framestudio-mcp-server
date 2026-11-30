import { test } from "node:test";
import assert from "node:assert/strict";
import { searchTerm } from "../dist/lib/filter.js";
import { monthlyPrice, PLAN_MONTHLY_PRICES } from "../dist/lib/plans.js";
import { localDateISO } from "../dist/lib/dates.js";
import { describeError } from "../dist/lib/result.js";

test("search text cannot smuggle PostgREST grammar", () => {
  // The three that broke in production:
  assert.equal(searchTerm("Kariuki, John"), "Kariuki John");
  assert.equal(searchTerm("Acme (K) Ltd"), "Acme K Ltd");
  assert.equal(searchTerm("100%"), "100");
  // An expression cannot survive as one.
  assert.equal(searchTerm("a,b)c(d"), "a b c d");
  assert.ok(!/[%,()"*]/.test(searchTerm('a,b(c)d"e*f%g') ?? ""));
});

test("searchTerm answers null when there is nothing to search for", () => {
  assert.equal(searchTerm(""), null);
  assert.equal(searchTerm("   "), null);
  assert.equal(searchTerm(undefined), null);
  assert.equal(searchTerm("(),%"), null);
});

test("plan prices match the dashboard's constants", () => {
  // Mirrors framestudio-dashboard/src/lib/constants.js. The server used to
  // carry pro=2000 against the dashboard's 1000, so renewals overcharged.
  assert.deepEqual({ ...PLAN_MONTHLY_PRICES }, { free: 0, starter: 0, beta: 500, pro: 1000 });
  assert.equal(monthlyPrice("pro"), 1000);
  assert.equal(monthlyPrice("nonsense"), 0);
  assert.equal(monthlyPrice(null), 0);
});

test("localDateISO is the local calendar, not UTC", () => {
  const d = new Date(2026, 10, 30, 22, 0, 0); // 30 Nov 2026, 22:00 local
  assert.equal(localDateISO(d), "2026-11-30");
});

test("describeError reads PostgREST errors instead of printing [object Object]", () => {
  assert.equal(describeError(new Error("boom")), "boom");
  const pg = { message: "duplicate key", code: "23505", details: "Key (id)=(1)", hint: "nope" };
  const text = describeError(pg);
  assert.match(text, /duplicate key/);
  assert.match(text, /23505/);
  assert.match(text, /Key \(id\)=\(1\)/);
  assert.notEqual(text, "[object Object]");
});
