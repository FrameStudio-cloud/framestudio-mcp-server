// Spike: does a discriminated union survive the SDK's schema conversion, and is
// it still strict? (Registration is one thing; a round trip is the proof.)
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { flagFailures } from "../dist/lib/result.js";

const server = flagFailures(new McpServer({ name: "spike", version: "0" }));
(await import("../dist/tools/jobs.js")).registerJobTools(server);
const [a, b] = InMemoryTransport.createLinkedPair();
await server.connect(a);
const client = new Client({ name: "spike", version: "0" });
await client.connect(b);

const { tools } = await client.listTools();
const job = tools.find((t) => t.name === "framestudio_job");
console.log("tools:", tools.map((t) => t.name).join(", "));
console.log("job schema bytes:", JSON.stringify(job.inputSchema).length);
console.log("job schema keys:", Object.keys(job.inputSchema));
console.log("has anyOf/oneOf:", Boolean(job.inputSchema.anyOf || job.inputSchema.oneOf));

async function probe(label, args) {
  const r = await client.callTool({ name: "framestudio_job", arguments: args })
    .then((x) => ({ err: Boolean(x.isError), text: (x.content?.[0]?.text ?? "").slice(0, 110) }))
    .catch((e) => ({ err: true, text: String(e.message).slice(0, 110) }));
  console.log(`${label.padEnd(30)} ${r.err ? "refused" : "ok"}  ${r.text.replace(/\s+/g, " ")}`);
}

await probe("bad action", { action: "nope" });
await probe("missing required field", { action: "create" });
await probe("unknown field (strict?)", { action: "create", title: "x", bogus: 1 });
await probe("valid shape, no such job", { action: "status", job: "JB-9999", status: "approved" });
await client.close();
