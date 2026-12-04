# FrameStudio MCP Server

An MCP server that gives agents direct access to FrameStudio's dashboard data —
clients, jobs, invoices, Keel shops, team, studio documents, portfolio, and the
rest. Every tool is prefixed `framestudio_`.

Runs over stdio. Reads Supabase credentials from the environment.

```bash
pnpm install
pnpm dev      # tsx watch, runs src/index.ts directly
pnpm build    # tsc -> dist/
pnpm start    # node dist/index.js
```

Registered in `~/.config/opencode/opencode.json` under `mcp.servers.framestudio`.

> **Agent-facing guide:** `skills/framestudio-mcp/SKILL.md` — which tool to reach
> for, the rules the database enforces, and what the surface deliberately cannot
> do. The same file is installed at `~/.config/opencode/skills/framestudio-mcp/`
> so opencode loads it automatically; keep the two in step when the surface
> changes.

---

## Layout

```
src/
├─ index.ts            entry point, registers every tool group
├─ schemas.ts          one Zod schema per tool, all exported
├─ tools/*.ts          one file per domain (clients, jobs, portfolio, …)
└─ helpers             toCamelCase / toSnakeCase / handleError
```

Each `tools/<domain>.ts` exports a `register<Domain>Tools(server)` function that
the entry point calls. Adding a tool is a schema plus a `registerTool` block.

---

## The one rule that matters

**Register the schema itself — never `SomeSchema.shape`.**

```ts
// CORRECT
server.registerTool("framestudio_create_portfolio", {
  inputSchema: CreatePortfolioSchema,
}, handler);

// WRONG — silently drops unknown parameters
server.registerTool("framestudio_create_portfolio", {
  inputSchema: CreatePortfolioSchema.shape,
}, handler);
```

Taking `.shape` and handing it to the SDK rebuilds a plain `z.object()`, which
**throws away the `.strict()`** the schema was defined with. Zod's default is to
*strip* unknown keys, so a misspelled or unsupported parameter disappears and the
call returns success. There is no error, no warning, and the row is written
without the field you asked for.

This was a real bug: `kind` and `coverFit` were rejected by the database schema
for weeks while every caller got a 200.

The SDK accepts a full Zod object and parses with it, which preserves `.strict()`
and returns `-32602 Unrecognized key` for anything unexpected. Verified over an
in-memory transport:

```
inputSchema: Schema.shape  ->  ACCEPTED (stripped)
inputSchema: Schema        ->  REJECTED: Unrecognized key
```

**Every schema in `schemas.ts` must also be `.strict()`.** A schema without it
still strips, even when registered correctly. Both halves are required.

---

## Connecting a machine (`fs-mcp`)

The MCP has no login of its own: it borrows a real session, so it acts as a
person rather than as the shared bot.

```bash
npm link                      # once per checkout, or:
npm i -g github:FrameStudio-cloud/framestudio-mcp-server   # for a teammate

fs-mcp login                  # device flow: browser URL, one click, done
fs-mcp status                 # who am I acting as
fs-mcp logout                 # forget it here and revoke the connection
```

**The browser decides the identity** — approve while signed in as yourself and
the MCP is you; approve as a teammate and it is them, capped by their role. The
handoff is a one-time token for that person: nothing is emailed and no password
reaches the terminal. `FS_CONNECT_URL` says where the dashboard lives; it
defaults to `https://framestudio-dashboard.vercel.app` (the marketing site is a
different deployment and answers its paths with index.html).

**On a new machine there is nothing to copy.** The connect endpoint returns the
project URL and the **publishable** (anon) key — both already public in the
dashboard bundle — and `fs-mcp login` stores them in
`~/.secrets/framestudio-mcp.json` beside the session. The MCP server reads them
from there when its environment does not have them. The package also ships the
current publishable values as a last resort, so a login works even when the
dashboard deployment is behind; the endpoint and any local file override them,
which is what makes key rotation a deploy rather than a release. **The service
key is not part of this path:** a person's session is enough, because `getDb()`
uses the actor client whenever a session exists, and a guarded write needs that
person anyway. Keep the service key on owner/deployment machines only.

A linked CLI always runs `dist/`, so rebuild (`pnpm build`) after editing
TypeScript. `prepare` already builds on install.

## The other rule that matters

**A failure must be flagged as a failure.** Handlers return
`{ content: [{ text: "Error: …" }] }` as usual, and `flagFailures()` in
`src/lib/result.ts` — installed once in `index.ts` — sets `isError: true` on any
result whose text starts with `Error:`. Without it MCP reports a refused write
as a successful call, which is how a server with no JWT secret configured looked
like a working one for weeks.

Do not bypass the wrapper, and do not add a second `registerTool` path.

## Identity: guarded writes act as a real person

`getActorClient()` (`src/supabase.ts`) is the only client a write to a guarded
table may use. `jobs_guard()`, `enforce_publish_cap()` and `publish_pricing()`
read `auth.uid()`; with the service credential that is NULL and they refuse —
correctly. Three ways to become a person, best first:

0. `~/.secrets/framestudio-mcp.json` (or `FS_MCP_SESSION_FILE`) — what
   `fs-mcp login` writes: an access token plus a refresh token for **the person
   who consented**. This is the only path where two humans using the MCP are two
   humans, so RLS and attribution follow them.
1. `FS_MCP_EMAIL` + `FS_MCP_PASSWORD` — the service/automation account. Signs in
   through GoTrue with the anon key. No shared secret, but one identity for
   everyone who runs this server.
2. `SUPABASE_JWT_SECRET` / `SUPABASE_OWNER_JWT` — the old minted-token path,
   kept as a fallback because it holds a secret that can mint any user.

With none, guarded writes refuse with a message naming the fix. That is the
correct behaviour; do not "fix" it by writing as `service_role`.


`framestudio_update_invoice` refuses `status: paid`. Money is a payment, not a
field: `framestudio_record_invoice_payment` runs the dashboard's own
`record_invoice_payment()`, which writes the payment row, rolls `amount_paid` up
and writes the `income` row the revenue charts read.

| | before v2 | now |
|---|---|---|
| tools | 115 | **25** |
| `tools/list` payload | 97KB | **49KB** |
| ~tokens of definitions per turn | 24,300 | **12,200** |

## The read surface

```
framestudio_today   one call: money overdue/due, jobs awaiting review, deadlines,
                    expiring shops, unread, running timers
framestudio_find    one kind of record, filtered (22 kinds)
framestudio_get     one record by uuid / JB-0007 / FS-INV-0007 / slug / name
framestudio_search  free text across domains
framestudio_dashboard_summary, framestudio_get_job
```

`src/lib/kinds.ts` lists the kinds; `src/tools/read.ts` holds the projections and
the filters each kind supports. A filter a kind cannot honour is **refused by
name** (`client does not filter on priority. Legal filters: stage, status.`)
rather than silently ignored.

There are no `framestudio_list_*` tools left — `npm test` fails if one comes back,
because that is the shape that put 91KB of rows on the wire.

## The write surface

Every domain is one tool with an `action`:

| tool | actions |
|---|---|
| `framestudio_job` | create, update, assign, status, comment, criteria |
| `framestudio_invoice` | create, update, payment |
| `framestudio_client` | create, update, delete |
| `framestudio_focus` | create, update, status, delete |
| `framestudio_content` | blog.*, portfolio.* (create / update / delete) |
| `framestudio_price` | create, update, delete, publish, published |
| `framestudio_team` | list, roles, grant, set_role, set_status, check_job_access |
| `framestudio_studio` | doc.*, asset.create, link.create, library.* |
| `framestudio_keel` | shops, renew, lock, unlock, plan, payment, activity, payments, fee, usage, feedback, dismissals, features, feature, chat, shopActivity |
| `framestudio_keel_content` | announcements, announcement.*, videos, video.*, docs, doc, doc.* |
| `framestudio_link`, `framestudio_timer`, `framestudio_craftbook`, `framestudio_diagram`, `framestudio_notification` | create / update / delete / domain verbs |
| `framestudio_create_income`, `framestudio_update_income`, `framestudio_create_expense`, `framestudio_update_expense` | the four money records still standing alone |

The shape is a **flat object with an `action` enum**, not a discriminated union:
a union validates correctly but the SDK converts it to an empty JSON Schema, so
the model sees a tool with no parameters at all — verified over a round trip.
The flat schema keeps every field visible; each action is then re-validated
against its own `.strict()` schema before it runs:

```
{ action: "create" }                    -> Error: create — title: Required
{ action: "create", nonsense: 1 }       -> refused, unrecognized key
{ action: "status", job: "JB-9999" }    -> Error: No job matches "JB-9999"
```

Adding a domain is `registerDomain(server, { name, title, description, actions })`
in `src/lib/actions.ts`. Each action is `{ summary, schema, run }`, where `schema`
is the strict object the old per-verb tool accepted — reuse it rather than
writing a new one, so validation and error messages do not fork. Watch for a
field named `action` inside a reused schema: it is shadowed by the tool's own
verb (that is why job criteria use `operation`).

## Adding a tool

1. Add the schema to `schemas.ts` — object-level `.strict()` on, sensible
   defaults, `.describe()` on anything a model could misread.
2. Add the `registerTool` block in the right `tools/*.ts`, passing the schema.
3. Return `{ content: [{ type: "text", text: … }] }`, with `toCamelCase()` on
   anything read from the database.
4. Wrap the handler in `try/catch` and return `handleError(e)`.
5. `pnpm build` — `dist/` is gitignored but `tsc` is the type gate.

Writes that reach the database still pass through the dashboard's RLS and
triggers. The service credential bypasses RLS, so a tool is not a permission
system: `jobs_guard()` decides what is legal, not the MCP.

---

## Reference: portfolio

`portfolio_projects` holds both shelves of the work page.

| Field | Type | Notes |
|---|---|---|
| `kind` | `project` \| `design` | `project` = whole build (work grid). `design` = one section of a site (design shelf). Defaults to `project`. |
| `coverFit` | `cover` \| `contain` | How the first screenshot fills its card. `contain` for tall or very wide captures. |
| `coverPalette` | 0–5 | Placeholder gradient index, **not** the site's real colours. |
| `published` | boolean | Post `false` unless told to publish. |

`screenshots`, `palette`, `fonts`, `stack` and `story` are nested arrays that
round-trip independently — verify each with `get_portfolio` after a write,
because a partial write is silent.

---

## Reference: pricing

`pricing_items` is the working list; `pricing_publications` is what a website
reads. Two tables, because "save a figure" and "show it to a customer" are
different moments.

| Field | Type | Notes |
|---|---|---|
| `priceMode` | `fixed` \| `from` \| `range` \| `custom` | Decides which figures are legal. `custom` carries none and prints *Let's talk*. |
| `amount` / `amountMax` | number \| null | `pricing_amount_shape` enforces the pairing: custom = neither, range = both, anything else = `amount` only. |
| `period` | `project` \| `month` \| `year` \| `day` \| `each` \| `none` | What the figure buys. |
| `included` | boolean | `false` = draft: kept in the list, left out of every publish. |
| `internalNote` | string | Why the number is that number. Never published — it is not in the RPC payload at all. |

**Editing is not publishing.** `update_pricing_item` changes the working list and
nothing else; `publish_pricing` writes the snapshot. Between the two an item
reads `state: "changed"` — saved, but the site still has the old figure.
`get_published_pricing` returns the snapshot exactly as the site sees it, which is
the only honest answer to "what do we charge?".

Publishing runs as the owner (`getOwnerClient`) because `publish_pricing()`
re-checks `team_can('pricing:publish')` against `auth.uid()`. Without a JWT
secret the tool returns setup instructions and writes nothing.

---

## See also

- `framestudio-dashboard/AGENTS.md` — the full tool inventory and the data model
  the tools sit on.
- The `portfolio-post` skill — how to build a portfolio entry end to end.
