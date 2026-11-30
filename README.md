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
correctly. Two ways to become a person, preferred first:

1. `FS_MCP_EMAIL` + `FS_MCP_PASSWORD` — signs in through GoTrue with the anon
   key, exactly like the dashboard. No shared secret, real attribution.
2. `SUPABASE_JWT_SECRET` / `SUPABASE_OWNER_JWT` — the previous minted-token path,
   kept as a fallback because it holds a secret that can mint any user.

With neither, guarded writes refuse with a message naming the fix. That is the
correct behaviour; do not "fix" it by writing as `service_role`.

`framestudio_update_invoice` refuses `status: paid`. Money is a payment, not a
field: `framestudio_record_invoice_payment` runs the dashboard's own
`record_invoice_payment()`, which writes the payment row, rolls `amount_paid` up
and writes the `income` row the revenue charts read.

## The read surface is three tools, not forty

`framestudio_today`, `framestudio_find` and `framestudio_get` answer what the
per-table `list_*` / `get_*` tools answered, with one schema each instead of
twenty:

```
today  -> money overdue/due, jobs waiting on a review, deadlines, expiring
          shops, unread notifications, running timers. One call, one screen.
find   -> one kind of record, filtered (type=client|job|invoice|focus|...).
          Money and long bodies are left out; that is what get is for.
get    -> one record in full by uuid / JB-0007 / FS-INV-0007 / slug / exact name.
```

`src/lib/kinds.ts` lists the kinds; `src/tools/read.ts` holds the column
projections and the filters each kind supports. A filter a kind cannot honour is
**refused by name** (`client does not filter on priority. Legal filters: stage,
status.`) rather than silently ignored.

`src/lib/superseded.ts` names the read tools these replace. They are dropped at
startup when `FS_COMPAT=0`; the default keeps them so an agent that knows the old
names still works. Flipping the flag is the change that shrinks `tools/list`:

| | tools | payload |
|---|---|---|
| default (`FS_COMPAT=1`) | 119 | 102KB |
| lean (`FS_COMPAT=0`) | 95 | 82KB |

Some tools deliberately survive the cut because `find`/`get` do not do their job:
`get_job` (the brief plus its thread), `list_team` (role and effective
capabilities), `list_roles`, `list_studio_links`, `search_all`, and
`dashboard_summary`.

## The write surface is one tool per domain

`framestudio_job`, `framestudio_invoice`, `framestudio_client` and
`framestudio_focus` each carry an `action` instead of being six or four separate
tools. Choosing between `create_job` and `update_job` and `assign_job` was a
decision the model had to make before it had a brief in hand.

The shape is a **flat object with an `action` enum**, not a discriminated union.
A union validates correctly but the SDK converts it to an empty JSON Schema, so
the model sees a tool with no parameters at all — verified over a round trip,
not assumed. A flat schema keeps every field visible; each action is then
re-validated against its own `.strict()` schema before it runs, so

```
{ action: "create" }                    -> Error: create — title: Required
{ action: "create", nonsense: 1 }       -> refused, unrecognized key
{ action: "status", job: "JB-9999" }    -> Error: No job matches "JB-9999"
```

one field cannot carry two meanings: `framestudio_job` action `criteria` takes
`operation` (`add` / `tick` / `untick` / `remove` / `replace`), because `action`
is already the tool's own verb.

Adding a domain is `registerDomain(server, { name, title, description, actions })`
in `src/lib/actions.ts`. Each action is `{ summary, schema, run }`, where `schema`
is the strict object the old per-verb tool accepted — reuse it rather than
writing a new one, so validation and error messages do not fork.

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
