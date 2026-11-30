// Verb/domain histogram of the current tool surface.
import { readdirSync, readFileSync } from "node:fs";

const names = new Set();
for (const f of readdirSync("dist/tools").filter((f) => f.endsWith(".js"))) {
  const s = readFileSync("dist/tools/" + f, "utf8");
  for (const m of s.matchAll(/"framestudio_([a-z_]+)"/g)) names.add(m[1]);
}
const all = [...names];
const verbs = {};
for (const n of all) { const v = n.split("_")[0]; verbs[v] = (verbs[v] ?? 0) + 1; }
console.log("total tools:", all.length);
console.log(Object.entries(verbs).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${v} ${k}`).join("  "));

const byDomain = {};
for (const n of all) {
  const d = n.replace(/^[a-z]+_/, "").split("_")[0];
  byDomain[d] = (byDomain[d] ?? 0) + 1;
}
console.log("\nby first word after the verb:", Object.entries(byDomain).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}:${v}`).join("  "));
