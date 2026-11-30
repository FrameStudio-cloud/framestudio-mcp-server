import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { getDb, getKeelClient, getKeelAdminToken, getMainClient, ownerId, type Db } from "../supabase.js";
import { FindSchema, GetRecordSchema, TodaySchema } from "../schemas.js";
import { toCamelCase, handleError } from "../utils.js";
import { localDateISO } from "../lib/dates.js";
import { searchTerm } from "../lib/filter.js";
import type { FindKind } from "../lib/kinds.js";

/**
 * The read surface: three tools instead of forty.
 *
 * Every `list_*` and `get_*` tool answered one shape of question with one schema
 * of its own, so the model had to hold 40 names and pick the right one — and
 * each carried a full table row, which is how `list_blogs` came to answer with
 * 91KB. Here the shape of the answer is chosen once:
 *
 *   today  -> what needs a person now (a situation, not a table)
 *   find   -> a list of one thing, filtered
 *   get    -> one record in full, by whatever reference you have
 *
 * The per-kind column lists below are the projections: a list returns what a
 * list is for, not the whole row.
 */

type FilterOp = "eq" | "ilike" | "gte" | "lte";

type Filter = {
  column: string;
  op: FilterOp;
  /** A uuid column cannot be compared to a name: resolve it first. */
  resolve?: "member" | "client";
};

type Kind = {
  table: string;
  /** What a list may return. Never `*` — that is what get is for. */
  summary: string;
  /** Columns a human-readable reference may match, most specific first. */
  refs?: string[];
  /** Free-text columns used by `search`. */
  search?: string[];
  /** Legal filter names for this kind; anything else is refused by name. */
  filters?: Record<string, Filter>;
  order?: { column: string; ascending?: boolean; nullsFirst?: boolean };
  /** Read through the owner's personal scope: RLS is auth.uid() = user_id. */
  personal?: boolean;
  /** Adds a display reference (JB-0007, FS-INV-0007) and money fields. */
  decorate?: "job" | "invoice" | "price" | "timer";
  /** Special reference syntax, e.g. JB-0007. */
  numbered?: { column: "number_seq"; prefix: string };
  slug?: boolean;
};

const KINDS: Record<FindKind, Kind> = {
  client: {
    table: "clients",
    summary: "id,name,business,email,phone,whatsapp,live_url,stage,project_status,project_value,assigned_to,created_at",
    refs: ["name", "business"],
    search: ["name", "business"],
    filters: {
      stage: { column: "stage", op: "eq" },
      status: { column: "project_status", op: "eq" },
    },
    order: { column: "created_at", ascending: false },
  },
  job: {
    table: "jobs",
    summary:
      "id,number_seq,title,summary,status,priority,client_id,assigned_to,due_date,estimate_hours,brief_version,seen_at,delivered_at,created_at,updated_at",
    refs: ["title"],
    search: ["title", "summary"],
    filters: {
      status: { column: "status", op: "eq" },
      priority: { column: "priority", op: "eq" },
      client: { column: "client_id", op: "eq", resolve: "client" },
      assignee: { column: "assigned_to", op: "eq", resolve: "member" },
    },
    order: { column: "created_at", ascending: false },
    decorate: "job",
    numbered: { column: "number_seq", prefix: "JB" },
  },
  invoice: {
    table: "invoices",
    summary:
      "id,number_seq,client_name,client_email,amount,amount_paid,status,issued,due,sent_at,viewed_at,job_id,created_at",
    refs: ["client_name"],
    search: ["client_name", "description"],
    filters: {
      status: { column: "status", op: "eq" },
      client: { column: "client_name", op: "ilike" },
      since: { column: "issued", op: "gte" },
      until: { column: "due", op: "lte" },
    },
    order: { column: "created_at", ascending: false },
    decorate: "invoice",
    numbered: { column: "number_seq", prefix: "FS-INV" },
  },
  focus: {
    table: "focus_items",
    summary: "id,content,project,status,priority,due_date,assigned_to,completed_at,created_at",
    refs: ["content"],
    search: ["content", "project"],
    filters: {
      status: { column: "status", op: "eq" },
      priority: { column: "priority", op: "eq" },
      project: { column: "project", op: "ilike" },
      until: { column: "due_date", op: "lte" },
    },
    order: { column: "created_at", ascending: false },
    personal: true,
  },
  link: {
    table: "links",
    summary: "id,client_name,category,live_url,github_repo,favourite,tags,created_at",
    refs: ["client_name"],
    search: ["client_name", "live_url", "notes"],
    filters: { category: { column: "category", op: "eq" } },
    order: { column: "created_at", ascending: false },
  },
  blog: {
    table: "blogs",
    summary: "id,slug,title,excerpt,site,author,tags,published,date,updated_at",
    refs: ["title", "slug"],
    search: ["title", "excerpt", "tags"],
    filters: {
      status: { column: "published", op: "eq" },
      category: { column: "site", op: "eq" },
    },
    order: { column: "updated_at", ascending: false },
    slug: true,
  },
  portfolio: {
    table: "portfolio_projects",
    summary: "id,slug,title,category,kind,excerpt,site,published,live_url,tags,date,updated_at",
    refs: ["title", "slug"],
    search: ["title", "excerpt", "tags", "stack"],
    filters: {
      status: { column: "published", op: "eq" },
      category: { column: "category", op: "eq" },
      kind: { column: "kind", op: "eq" },
    },
    order: { column: "updated_at", ascending: false },
    slug: true,
  },
  price: {
    table: "pricing_items",
    summary:
      "id,category,name,summary,price_mode,amount,amount_max,period,features,badge,featured,included,sort_order,updated_at",
    refs: ["name"],
    search: ["name", "summary", "category", "badge"],
    filters: {
      category: { column: "category", op: "eq" },
      status: { column: "included", op: "eq" },
    },
    order: { column: "sort_order", ascending: true },
    decorate: "price",
  },
  team: {
    table: "team_members",
    summary: "id,user_id,email,name,role_id,status,overrides,must_change_password,last_seen_at,started_on",
    refs: ["email", "name"],
    search: ["email", "name"],
    filters: { status: { column: "status", op: "eq" } },
    order: { column: "name", ascending: true },
  },
  library: {
    table: "studio_library",
    summary: "id,title,url,kind,status,summary,tags,added_by,updated_at",
    refs: ["title", "url"],
    search: ["title", "summary", "note", "url", "tags"],
    filters: {
      kind: { column: "kind", op: "eq" },
      status: { column: "status", op: "eq" },
    },
    order: { column: "created_at", ascending: false },
  },
  doc: {
    table: "studio_docs",
    summary: "id,slug,title,summary,sort_order,updated_at",
    refs: ["title", "slug"],
    search: ["title", "summary"],
    order: { column: "sort_order", ascending: true },
    slug: true,
  },
  asset: {
    table: "studio_assets",
    summary: "id,name,kind,variant,format,storage_path,external_url,description,sort_order,updated_at",
    refs: ["name"],
    search: ["name", "description"],
    filters: {
      kind: { column: "kind", op: "eq" },
      category: { column: "variant", op: "eq" },
    },
    order: { column: "sort_order", ascending: true },
  },
  timer: {
    table: "timers",
    summary: "id,title,description,type,running,accumulated_ms,started_at,updated_at",
    refs: ["title"],
    search: ["title", "description"],
    order: { column: "updated_at", ascending: false },
    personal: true,
    decorate: "timer",
  },
  notification: {
    table: "notifications",
    summary: "id,type,message,link,read,created_at",
    refs: ["message"],
    search: ["message"],
    filters: { status: { column: "read", op: "eq" } },
    order: { column: "created_at", ascending: false },
    personal: true,
  },
  expense: {
    table: "expenses",
    summary: "id,description,amount,category,date,payment_method,created_at",
    refs: ["description"],
    search: ["description", "category"],
    filters: {
      category: { column: "category", op: "eq" },
      since: { column: "date", op: "gte" },
      until: { column: "date", op: "lte" },
    },
    order: { column: "date", ascending: false },
  },
  income: {
    table: "income",
    summary: "id,client_name,amount,service_type,payment_method,date,description,created_at",
    refs: ["client_name"],
    search: ["client_name", "description"],
    filters: {
      client: { column: "client_name", op: "ilike" },
      category: { column: "service_type", op: "eq" },
      since: { column: "date", op: "gte" },
      until: { column: "date", op: "lte" },
    },
    order: { column: "date", ascending: false },
  },
  diagram: {
    table: "schema_diagrams",
    summary: "id,diagram_id,name,description,diagram_type,updated_at",
    refs: ["name", "diagram_id"],
    search: ["name", "description"],
    order: { column: "updated_at", ascending: false },
  },
  lead: {
    table: "leads",
    summary: "id,name,business_name,business_type,phone,need,budget_range,deadline,source,status,created_at",
    refs: ["name", "phone", "business_name"],
    search: ["name", "business_name", "need"],
    filters: { status: { column: "status", op: "eq" } },
    order: { column: "created_at", ascending: false },
  },
  agent: {
    table: "agent_status",
    summary: "id,agent_name,role,status,current_lead_name,current_action,department,last_activity_at,messages_handled",
    refs: ["agent_name"],
    search: ["agent_name", "department"],
    filters: { status: { column: "status", op: "eq" } },
  },
  conversation: {
    table: "conversations",
    summary: "id,lead_id,role,message,timestamp",
    search: ["message"],
    order: { column: "timestamp", ascending: false },
  },
  announcement: {
    table: "announcements",
    summary: "id,title,message,variant,priority,starts_at,expires_at,link_url,link_text,is_active,created_at",
    refs: ["title"],
    search: ["title", "message"],
    filters: { category: { column: "variant", op: "eq" } },
    order: { column: "created_at", ascending: false },
    // announcements live in the Keel project
  },
  craftbook: {
    table: "craftbook",
    summary: "id,title,category,tags,pinned,updated_at",
    refs: ["title"],
    search: ["title", "category", "tags"],
    filters: { category: { column: "category", op: "eq" } },
    order: { column: "updated_at", ascending: false },
    personal: true,
  },
};

/** Kinds whose table is in the Keel project rather than the dashboard's. */
const KEEL_KINDS = new Set<FindKind>(["announcement"]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `row` is already camelCased (every caller runs toCamelCase first). */
function refOf(kind: Kind, row: Record<string, unknown>): Record<string, unknown> {
  const out = { ...row };
  if (kind.numbered && row.numberSeq != null) {
    out.ref = `${kind.numbered.prefix}-${String(Number(row.numberSeq)).padStart(4, "0")}`;
  }
  if (kind.decorate === "invoice") {
    out.balanceDue = Math.max(
      (Number(row.amount) || 0) - (Number(row.amountPaid) || 0),
      0
    );
  }
  if (kind.decorate === "timer" && row.running && row.startedAt) {
    const elapsed = Date.now() - Date.parse(String(row.startedAt));
    out.runningFor = Number.isFinite(elapsed) ? Math.max(Math.round(elapsed / 1000), 0) : null;
  }
  return out;
}

async function clientFor(kind: Kind): Promise<Db> {
  // Personal tables are `auth.uid() = user_id` and the MCP is not that user, so
  // RLS would return nothing for them. They are read on the owner's behalf with
  // the service key, scoped to ownerId by hand — which is why read.ts is on the
  // RLS-bypass allowlist in test/contract.test.mjs.
  return kind.personal ? getMainClient() : getDb();
}

/** Filters this server cannot honour are refused by name, never ignored. */
const SHAPE_FILTERS = ["type", "search", "limit", "offset", "overdue", "unassigned", "includeDrafts", "published", "included", "unread"];

function assertFilters(kindName: FindKind, kind: Kind, params: Record<string, unknown>) {
  const given = Object.entries(params)
    .filter(([k, v]) => v !== undefined && !SHAPE_FILTERS.includes(k))
    .map(([k]) => k);
  const legal = Object.keys(kind.filters ?? {});
  const illegal = given.filter((f) => !legal.includes(f));
  if (illegal.length) {
    throw new Error(
      `${kindName} does not filter on ${illegal.join(", ")}. ` +
        (legal.length ? `Legal filters: ${legal.join(", ")}. ` : "It takes search only. ") +
        `Use framestudio_get when you want the whole record.`
    );
  }
}

/** published / included / unread are the same filter as status, spelled kindly. */
function statusFor(kindName: FindKind, params: Record<string, unknown>): unknown {
  if (params.status !== undefined) return params.status;
  if (params.published !== undefined) return params.published;
  if (params.included !== undefined) return params.included;
  if (params.unread !== undefined && kindName === "notification") return !params.unread;
  return undefined;
}

export function registerReadTools(server: McpServer) {
  // ── find ───────────────────────────────────────────────────────────────────
  server.registerTool(
    "framestudio_find",
    {
      title: "Find",
      description: `List one kind of record, filtered. Use this instead of a per-table list tool: type plus whatever filters that type supports. Money, line items and long bodies are left out on purpose - follow up with framestudio_get when you have found the row.`,
      inputSchema: FindSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const kindName = params.type as FindKind;
        const kind = KINDS[kindName];
        if (!kind) throw new Error(`Unknown type "${kindName}".`);
        assertFilters(kindName, kind, params as Record<string, unknown>);

        const db = KEEL_KINDS.has(kindName) ? (getKeelClient() as unknown as Db) : await clientFor(KINDS[kindName]);
        let query = db.from(kind.table).select(kind.summary);
        if (kind.personal) query = query.eq("user_id", ownerId);

        for (const [name, filter] of Object.entries(kind.filters ?? {})) {
          let value: unknown =
            filter.column === "published" || filter.column === "included" || filter.column === "read"
              ? statusFor(kindName, params as Record<string, unknown>)
              : (params as Record<string, unknown>)[name];
          if (value === undefined) continue;
          // A uuid column cannot be compared to a name; resolve it first, and
          // fail loudly when the name is ambiguous rather than matching nothing.
          if (filter.resolve === "member") value = await resolveMember(String(value));
          if (filter.resolve === "client") value = await resolveClient(String(value));
          query =
            filter.op === "eq"
              ? query.eq(filter.column, value)
              : filter.op === "ilike"
                ? query.ilike(filter.column, `%${value}%`)
                : filter.op === "gte"
                  ? query.gte(filter.column, value)
                  : query.lte(filter.column, value);
        }

        const term = searchTerm(params.search);
        if (term && kind.search?.length) {
          query = query.or(kind.search.map((c) => `${c}.ilike.%${term}%`).join(","));
        }

        // Two filters that are not columns but shapes of a query.
        if (params.overdue && kindName === "invoice") {
          // Only money that was actually asked for can be overdue: a draft was
          // never sent, so nothing is owed on it.
          query = query.lt("due", localDateISO()).in("status", ["sent", "partial", "overdue"]);
        }
        if (params.overdue && kindName === "job") {
          query = query.lt("due_date", localDateISO()).not("status", "in", '("approved","cancelled")');
        }
        if (params.overdue && kindName === "focus") {
          query = query.lt("due_date", localDateISO()).neq("status", "done");
        }
        if (params.unassigned && kindName === "job") query = query.is("assigned_to", null);
        if (kindName === "job" && !params.includeDrafts && params.status === undefined) {
          query = query.neq("status", "draft");
        }

        if (kind.order) {
          const { column, ...rest } = kind.order;
          query = query.order(column, rest);
        }
        const { data, error } = await query.range(
          params.offset,
          params.offset + params.limit - 1
        );
        if (error) throw error;

        const rows = toCamelCase(data ?? []).map((row: Record<string, unknown>) =>
          refOf(kind, row)
        );
        if (!rows.length) {
          return {
            content: [{ type: "text", text: `_No ${kindName} matches that._` }],
          };
        }
        return { content: [{ type: "text", text: JSON.stringify(rows, null, 2) }] };
      } catch (e) {
        return { content: [{ type: "text", text: handleError(e) }] };
      }
    }
  );

  // ── get ────────────────────────────────────────────────────────────────────
  server.registerTool(
    "framestudio_get",
    {
      title: "Get One Record",
      description: `One record in full, by whatever reference you have: a uuid, JB-0007, FS-INV-0007, a slug, or an exact name/title. Use framestudio_find when you only have a filter.`,
      inputSchema: GetRecordSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const kindName = params.type as FindKind;
        const kind = KINDS[kindName];
        if (!kind) throw new Error(`Unknown type "${kindName}".`);
        const db = KEEL_KINDS.has(kindName) ? (getKeelClient() as unknown as Db) : await clientFor(KINDS[kindName]);
        const ref = params.ref.trim();

        let query = db.from(kind.table).select("*");
        if (kind.personal) query = query.eq("user_id", ownerId);

        let match;
        const numbered = kind.numbered;
        const asNumber = ref.replace(/\D/g, "");
        if (numbered && new RegExp(`^${numbered.prefix.replace(/-/g, "-?")}-?0*\\d+$`, "i").test(ref)) {
          match = query.eq(numbered.column, Number(asNumber));
        } else if (UUID_RE.test(ref)) {
          match = query.eq("id", ref);
        } else if (kind.slug && /^[a-z0-9-]+$/i.test(ref)) {
          // try slug first, then a name, so "pricing-page" and "Pricing page" both work
          const bySlug = await query.eq("slug", ref).maybeSingle();
          if (bySlug.error) throw bySlug.error;
          if (bySlug.data) {
            return {
              content: [
                { type: "text", text: JSON.stringify(refOf(kind, toCamelCase(bySlug.data)), null, 2) },
              ],
            };
          }
          match = db.from(kind.table).select("*").ilike("title", ref);
        } else if (kind.refs?.length) {
          match = query.ilike(kind.refs[0], ref);
        } else {
          match = query.eq("id", ref);
        }

        const { data, error } = await match;
        if (error) throw error;
        const rows = (data ?? []) as Record<string, unknown>[];
        if (!rows.length) {
          throw new Error(`No ${kindName} matches "${ref}". Try framestudio_find with a search.`);
        }
        if (rows.length > 1) {
          return {
            content: [
              {
                type: "text",
                text:
                  `${rows.length} ${kindName} records match "${ref}". Narrow it down with framestudio_find, ` +
                  `then call this with the id:\n\n` +
                  JSON.stringify(rows.map((r) => refOf(kind, toCamelCase(r))), null, 2),
              },
            ],
          };
        }
        return {
          content: [
            { type: "text", text: JSON.stringify(refOf(kind, toCamelCase(rows[0])), null, 2) },
          ],
        };
      } catch (e) {
        return { content: [{ type: "text", text: handleError(e) }] };
      }
    }
  );

  // ── today ──────────────────────────────────────────────────────────────────
  server.registerTool(
    "framestudio_today",
    {
      title: "What Needs Me Today",
      description: `The situation in one call: money overdue and due soon, jobs waiting on a review, jobs sent back, deadlines inside the window, expiring shops, unread notifications, running timers. Replaces calling five list tools and joining them by hand. Pass days to widen the deadline window.`,
      inputSchema: TodaySchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (params) => {
      try {
        const db = await getDb();
        // Personal tables are auth.uid() = user_id; the MCP is not that user, so
        // they are read on the owner's behalf and scoped by hand.
        const personal = getMainClient();
        const today = localDateISO();
        const horizon = localDateISO(new Date(Date.now() + params.days * 86400000));
        const MONEY = ["sent", "partial", "overdue"];

        const [openInvoices, jobs, focus, unread, timers] = await Promise.all([
          db
            .from("invoices")
            .select("id,number_seq,client_name,amount,amount_paid,status,due")
            .in("status", MONEY),
          db
            .from("jobs")
            .select("id,number_seq,title,status,due_date,assigned_to")
            .in("status", ["delivered", "changes", "working", "accepted", "assigned"]),
          personal
            .from("focus_items")
            .select("id,content,status,due_date,priority")
            .eq("user_id", ownerId)
            .neq("status", "done")
            .not("due_date", "is", null)
            .lte("due_date", horizon),
          personal.from("notifications").select("id", { count: "exact", head: true }).eq("user_id", ownerId).eq("read", false),
          personal.from("timers").select("id,title,running,started_at,accumulated_ms").eq("user_id", ownerId).eq("running", true),
        ]);

        const err = openInvoices.error || jobs.error || focus.error || unread.error || timers.error;
        if (err) throw err;

        const money = toCamelCase(openInvoices.data ?? []).map((inv: Record<string, unknown>) => ({
          ...refOf(KINDS.invoice, inv),
          overdue: String(inv.due ?? "") < today,
        }));
        const overdue = money.filter((m: { overdue: boolean }) => m.overdue);
        const soon = money.filter((m: { overdue: boolean }) => !m.overdue);

        const jobRows = toCamelCase(jobs.data ?? []).map((j: Record<string, unknown>) =>
          refOf(KINDS.job, j)
        );
        const dueSoon = toCamelCase(focus.data ?? []).map((f: Record<string, unknown>) => ({
          ...f,
          overdue: String(f.due_date ?? "") < today,
        }));

        const summary = {
          today,
          money: {
            overdueKes: overdue.reduce((s: number, m: { balanceDue: number }) => s + m.balanceDue, 0),
            dueSoonKes: soon.reduce((s: number, m: { balanceDue: number }) => s + m.balanceDue, 0),
            overdue: overdue.map((m: Record<string, unknown>) => ({
              ref: m.ref, client: m.clientName, balanceDue: m.balanceDue, due: m.due,
            })),
            dueSoon: soon.map((m: Record<string, unknown>) => ({
              ref: m.ref, client: m.clientName, balanceDue: m.balanceDue, due: m.due,
            })),
          },
          jobs: {
            awaitingReview: jobRows
              .filter((j: { status: string }) => j.status === "delivered")
              .map((j: Record<string, unknown>) => ({ ref: j.ref, title: j.title, by: j.assignedTo })),
            sentBack: jobRows
              .filter((j: { status: string }) => j.status === "changes")
              .map((j: Record<string, unknown>) => ({ ref: j.ref, title: j.title, by: j.assignedTo })),
            open: jobRows.filter((j: { status: string }) => !["delivered", "changes"].includes(j.status)).length,
            overdue: jobRows
              .filter((j: { dueDate?: string }) => j.dueDate && String(j.dueDate) < today)
              .map((j: Record<string, unknown>) => ({ ref: j.ref, title: j.title, due: j.dueDate })),
          },
          deadlines: dueSoon.map((f: Record<string, unknown>) => ({
            what: f.content, due: f.dueDate, overdue: f.overdue, priority: f.priority,
          })),
          unread: unread.count ?? 0,
          timers: toCamelCase(timers.data ?? []).map((t: Record<string, unknown>) => ({
            title: t.title, running: t.running, startedAt: t.startedAt,
          })),
        };

        // Keel lives in another project and its token is optional: report it
        // when it is configured, stay quiet when it is not.
        try {
          if (process.env.KEEL_DOCS_ADMIN_TOKEN) {
            const keel = getKeelClient();
            const { data } = await keel.rpc("admin_list_keel_shops", { p_token: getKeelAdminToken() });
            const expiring = (data ?? [])
              .filter((s: { subscription_expires_at?: string }) => {
                const d = String(s.subscription_expires_at ?? "").slice(0, 10);
                return d && d >= today && d <= horizon;
              })
              .map((s: { name?: string; subscription_expires_at?: string }) => ({
                name: s.name, expires: String(s.subscription_expires_at).slice(0, 10),
              }));
            if (expiring.length) Object.assign(summary, { shopsExpiring: expiring });
          }
        } catch {
          // a Keel outage must not take the answer down with it
        }

        return { content: [{ type: "text", text: JSON.stringify(summary, null, 2) }] };
      } catch (e) {
        return { content: [{ type: "text", text: handleError(e) }] };
      }
    }
  );
}

/** "benard" / an email -> the team member's auth user id. */
async function resolveMember(who: string): Promise<string> {
  const db = await getDb();
  const needle = who.trim().toLowerCase();
  const { data, error } = await db
    .from("team_members")
    .select("user_id,email,name");
  if (error) throw error;
  const people = (data ?? []) as { user_id: string; email: string; name: string | null }[];
  const found =
    people.find((m) => (m.email ?? "").toLowerCase() === needle) ??
    people.find((m) => (m.name ?? "").toLowerCase() === needle) ??
    people.find((m) => (m.name ?? "").toLowerCase().includes(needle)) ??
    // "benard" should find bene, whose address is njugunabenard@… - the name on
    // the row is often a shortened form of it.
    people.find((m) => (m.email ?? "").toLowerCase().includes(needle));
  if (!found?.user_id) {
    throw new Error(`No team member matches "${who}". Run framestudio_find type=team to see who exists.`);
  }
  return found.user_id;
}

/** "Acme" -> a client uuid, for the filters that reference one. */
async function resolveClient(who: string): Promise<string> {
  const db = await getDb();
  const { data, error } = await db
    .from("clients")
    .select("id,name,business")
    .or(`name.ilike.%${searchTerm(who) ?? ""}%,business.ilike.%${searchTerm(who) ?? ""}%`);
  if (error) throw error;
  const rows = (data ?? []) as { id: string }[];
  if (!rows.length) throw new Error(`No client matches "${who}". Run framestudio_find type=client.`);
  if (rows.length > 1) {
    throw new Error(
      `"${who}" matches ${rows.length} clients, so the filter is ambiguous. Use the client id, or a fuller name.`
    );
  }
  return rows[0].id;
}
