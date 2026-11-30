import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { getMainClient } from "../supabase.js";
import { SearchAllSchema } from "../schemas.js";
import { toCamelCase, handleError, AUTH_USER_ID } from "../utils.js";
import { searchTerm } from "../lib/filter.js";

export function registerSearchTools(server: McpServer) {
  server.registerTool(
    "framestudio_search_all",
    {
      title: "Global Search",
      description:
        "Search across clients, focus tasks, links, invoices, and blogs in one call. Returns grouped hits {clients[], tasks[], links[], invoices[], blogs[]} — mirrors the dashboard Ctrl+K overlay.",
      inputSchema: SearchAllSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        // Commas and parens are PostgREST filter grammar: raw user text in `.or()`
        // failed with PGRST100 or silently matched nothing.
        const cleaned = searchTerm(params.query);
        if (!cleaned) throw new Error("Nothing to search for: pass at least one letter or number.");
        const q = `%${cleaned}%`;
        const n = params.limitPerDomain;
        const [clients, tasks, links, invoices, blogs] = await Promise.all([
          db.from("clients").select("id,name,business,stage").eq("user_id", AUTH_USER_ID).or(`name.ilike.${q},business.ilike.${q}`).limit(n),
          db.from("focus_items").select("id,content,project,status,priority").eq("user_id", AUTH_USER_ID).ilike("content", q).limit(n),
          db.from("links").select("id,client_name,category,live_url").eq("user_id", AUTH_USER_ID).ilike("client_name", q).limit(n),
          db.from("invoices").select("id,client_name,amount,status").eq("user_id", AUTH_USER_ID).ilike("client_name", q).limit(n),
          db.from("blogs").select("id,title,slug,site,published").or(`title.ilike.${q},excerpt.ilike.${q}`).limit(n),
        ]);
        const err = clients.error || tasks.error || links.error || invoices.error || blogs.error;
        if (err) throw err;
        const grouped = {
          clients: toCamelCase(clients.data || []),
          tasks: toCamelCase(tasks.data || []),
          links: toCamelCase(links.data || []),
          invoices: toCamelCase(invoices.data || []),
          blogs: toCamelCase(blogs.data || []),
        };
        return { content: [{ type: "text", text: JSON.stringify(grouped, null, 2) }] };
      } catch (e) { return { content: [{ type: "text", text: handleError(e) }] }; }
    }
  );
}
