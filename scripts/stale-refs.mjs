// Print cross-references to tools that leave the default surface, ignoring
// each tool's own registration name.
import { SUPERSEDED_BY_READ } from "../dist/lib/superseded.js";
import { readFileSync, readdirSync } from "node:fs";

const own = /^\s*"framestudio_[a-z_]+",?\s*$/;
for (const f of readdirSync("src/tools")) {
  readFileSync(`src/tools/${f}`, "utf8")
    .split("\n")
    .forEach((line, i) => {
      if (own.test(line)) return;
      for (const name of SUPERSEDED_BY_READ) {
        if (line.includes(name)) console.log(`${f}:${i + 1}  ${line.trim().slice(0, 160)}`);
      }
    });
}
