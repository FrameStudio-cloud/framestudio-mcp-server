#!/usr/bin/env node

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { registerClientTools } from "./tools/clients.js";
import { registerFocusTools } from "./tools/focus.js";
import { registerBlogTools } from "./tools/blogs.js";
import { registerLinkTools } from "./tools/links.js";
import { registerFinanceTools } from "./tools/finances.js";
import { registerKeelTools } from "./tools/keel.js";
import { registerNotificationTools } from "./tools/notifications.js";

const server = new McpServer({
  name: "framestudio-mcp-server",
  version: "1.0.0",
});

// Register all tool domains
registerClientTools(server);
registerFocusTools(server);
registerBlogTools(server);
registerLinkTools(server);
registerFinanceTools(server);
registerKeelTools(server);
registerNotificationTools(server);

// Start via stdio
async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("framestudio-mcp-server running via stdio");
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
