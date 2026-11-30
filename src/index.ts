#!/usr/bin/env node

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { registerClientTools } from "./tools/clients.js";
import { registerFocusTools } from "./tools/focus.js";
import { registerBlogTools } from "./tools/blogs.js";
import { registerLinkTools } from "./tools/links.js";
import { registerFinanceTools } from "./tools/finances.js";
import { registerKeelTools } from "./tools/keel.js";
import { registerPortfolioTools } from "./tools/portfolio.js";
import { registerNotificationTools } from "./tools/notifications.js";
import { registerAnnouncementTools } from "./tools/announcements.js";
import { registerKeelDocTools } from "./tools/keel_docs.js";
import { registerAnalyticsTools } from "./tools/analytics.js";
import { registerSearchTools } from "./tools/search.js";
import { registerTimerTools } from "./tools/timers.js";
import { registerCraftbookTools } from "./tools/craftbook.js";
import { registerDiagramTools } from "./tools/diagrams.js";
import { registerKeelOpsTools } from "./tools/keel_ops.js";
import { registerAgentTools } from "./tools/agents.js";
import { registerKeelContentTools } from "./tools/keel_content.js";
import { registerKeelInsightTools } from "./tools/keel_insights.js";
import { registerJobTools } from "./tools/jobs.js";
import { registerTeamTools } from "./tools/team.js";
import { registerStudioTools } from "./tools/studio.js";
import { registerPricingTools } from "./tools/pricing.js";
import { registerReadTools } from "./tools/read.js";
import { dropTools, flagFailures } from "./lib/result.js";
import { SUPERSEDED_BY_READ } from "./lib/superseded.js";

// Every tool is registered through a server that flags failed results as
// failures (MCP `isError`). Without it a refused write is reported as success.
const server = flagFailures(
  new McpServer({
    name: "framestudio-mcp-server",
    version: "1.4.0",
  })
);

// Register all tool domains
registerClientTools(server);
registerFocusTools(server);
registerBlogTools(server);
registerLinkTools(server);
registerFinanceTools(server);
registerKeelTools(server);
registerPortfolioTools(server);
registerNotificationTools(server);
registerAnnouncementTools(server);
registerKeelDocTools(server);
registerAnalyticsTools(server);
registerSearchTools(server);
registerTimerTools(server);
registerCraftbookTools(server);
registerDiagramTools(server);
registerKeelOpsTools(server);
registerAgentTools(server);
registerKeelContentTools(server);
registerKeelInsightTools(server);
registerJobTools(server);
registerTeamTools(server);
registerStudioTools(server);
registerPricingTools(server);
registerReadTools(server);

// FS_COMPAT=0 serves the lean surface: the per-table list/get tools that
// framestudio_find / framestudio_get / framestudio_today replace are dropped
// before the client ever sees them, which is what shrinks the payload the model
// is charged for on every turn.
if (process.env.FS_COMPAT === "0") {
  const dropped = dropTools(server, SUPERSEDED_BY_READ);
  console.error(
    `[framestudio-mcp] lean surface: dropped ${dropped.length} superseded read tools ` +
      `(set FS_COMPAT=1 to serve them again)`
  );
}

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
