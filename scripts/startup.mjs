// Cold-start probe: spawn the server exactly as opencode does and measure
// time from spawn to a full tools/list response.
import { spawn } from "node:child_process";

const modes = {
  "tsx src (what opencode runs)": ["node", ["node_modules/tsx/dist/cli.mjs", "src/index.ts"]],
  "node dist (built)": ["node", ["dist/index.js"]],
};

for (const [label, [cmd, args]] of Object.entries(modes)) {
  const t = performance.now();
  const child = spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"] });
  let buf = "";
  let firstByte = 0;
  const send = (o) => child.stdin.write(JSON.stringify(o) + "\n");

  const done = new Promise((resolve) => {
    child.stdout.on("data", (d) => {
      if (!firstByte) firstByte = performance.now() - t;
      buf += d.toString();
      for (const line of buf.split("\n")) {
        if (!line.trim()) continue;
        try {
          const msg = JSON.parse(line);
          if (msg.id === 1 && !child.sentList) {
            child.sentList = true;
            send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
          }
          if (msg.id === 2) resolve(performance.now() - t);
        } catch {}
      }
    });
    child.stderr.on("data", () => {});
  });

  send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "0" } } });

  const total = await done;
  child.kill();
  console.log(`${label.padEnd(32)} spawn+initialize: ${firstByte.toFixed(0)}ms   tools/list ready: ${total.toFixed(0)}ms`);
}
