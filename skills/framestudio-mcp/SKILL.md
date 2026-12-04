---
name: framestudio-mcp
description: Use when reading or changing FrameStudio dashboard data through the framestudio MCP server — clients, jobs and briefs, invoices and payments, the to-do board, pricing, portfolio and blog, studio docs and the Library, team capabilities, and the Keel shop/content admin. Covers which tool to reach for (today / find / get versus a domain action), the money and publishing rules the database enforces, what the surface deliberately cannot do, and the traps that have already cost time.
---

# FrameStudio MCP

An MCP server that reads and writes the FrameStudio dashboard's own database —
the same rows the dashboard UI edits, behind the same RLS policies and triggers.
Registered in opencode as `framestudio`, prefix `framestudio_`, **25 tools**.

The tool list is the shape of the old surface collapsed: there is no
`framestudio_list_clients` and no `framestudio_create_job` any more. Lists are
`framestudio_find`, one record is `framestudio_get`, and every domain is one
tool with an `action`.

## Connecting a machine

The MCP has no login of its own — it borrows a real session, so it acts as a
person rather than as a shared bot.

```
fs-mcp login      device flow: prints a URL, opens the browser, you approve
fs-mcp status     who you are acting as, capabilities, expiry
fs-mcp logout     forget it here and revoke the connection
```

**The browser decides who you become**, not the terminal. Approve while signed
in as Lewis and the MCP is Lewis (`*`); approve as a developer and it is that
developer, with their 28 capabilities. That is why handing someone the tool is
safe: they get their own access, never yours.

**There is nothing to copy onto a new machine.** `fs-mcp login` fetches the
project URL and the publishable key from the dashboard and stores them with the
session; the server reads them from there. The service key is owner-only and a
person's machine does not need it.

Prerequisites, each of which fails with a message that names itself: the account
must be in the workspace, `active`, and on a **permanent** password. The server
must know where the dashboard lives (`FS_CONNECT_URL`, default
`https://framestudio-dashboard.vercel.app`; the endpoints are `/api/mcp-connect`).

If `fs-mcp` is not a command, the package is not installed:

```bash
npm link                                        # this checkout
npm i -g github:FrameStudio-cloud/framestudio-mcp-server   # a teammate
```

A linked CLI runs `dist/`, so **rebuild after editing TypeScript** (`pnpm build`)
or it keeps executing the last build.

## Pick the tool in this order

1. **`framestudio_today`** — start here for anything situational. Money overdue
   and due soon, jobs awaiting review, jobs sent back, deadlines inside the
   window, unread count, running timers. One call, ~400 bytes. It replaces five
   list calls and the join you would do by hand.
2. **`framestudio_find { type, ...filters }`** — a list of one kind. 22 kinds:
   `client job invoice focus link blog portfolio price team library doc asset
   timer notification expense income diagram lead agent conversation
   announcement craftbook`. Filters are per-kind and are **refused by name**:
   `find { type: "client", priority: "high" }` answers *"client does not filter
   on priority. Legal filters: stage, status."* Read that message instead of
   retrying — the field does not exist for that kind.
3. **`framestudio_get { type, ref }`** — one record in full. `ref` is a uuid, a
   `JB-0007`, an `FS-INV-0007`, a slug, or an exact name/title. A name matching
   several rows returns the candidates rather than guessing.
4. **`framestudio_search_all { query }`** — free text across domains, when you do
   not know which kind it is. Grouped by domain, capped per domain.
5. **A domain action** — to change something. The table below is the whole write
   surface.

`find` returns `[]` when nothing matches, never prose. Both `find` and `get` leave
long bodies and money out on purpose: a list is a list, and `get` is one record.

## The write surface

| tool | actions |
|---|---|
| `framestudio_job` | `create` `update` `assign` `status` `comment` `criteria` |
| `framestudio_invoice` | `create` `update` `payment` |
| `framestudio_client` | `create` `update` `delete` |
| `framestudio_focus` | `create` `update` `status` `delete` |
| `framestudio_content` | `blog.create` `blog.update` `blog.delete` `portfolio.create` `portfolio.update` `portfolio.delete` |
| `framestudio_price` | `create` `update` `delete` `publish` `published` |
| `framestudio_team` | `list` `roles` `grant` `set_role` `set_status` `check_job_access` |
| `framestudio_studio` | `doc.create` `doc.update` `doc.delete` `asset.create` `link.create` `library.create` `library.update` |
| `framestudio_keel` | `shops` `renew` `lock` `unlock` `plan` `payment` `activity` `payments` `shopActivity` `chat` `fees` `usage` `feedback` `dismissals` `features` `feature` |
| `framestudio_keel_content` | `announcements` `announcement.create` `announcement.update` `videos` `video.create` `video.update` `docs` `doc` `doc.create` `doc.update` |
| `framestudio_link` | `create` `update` `delete` |
| `framestudio_timer` | `create` `update` `toggle` `reset` |
| `framestudio_craftbook` | `create` `update` |
| `framestudio_diagram` | `save` |
| `framestudio_notification` | `read` `readAll` `create` |
| `framestudio_create_income` / `update_income` / `create_expense` / `update_expense` | the four money records still standing alone |
| `framestudio_get_job` | one brief + its thread + the legal next moves |
| `framestudio_dashboard_summary` | all-time totals, best/worst month |

## The rules the database enforces (do not fight them)

**Money is a payment, not a field.** `framestudio_invoice` `update` refuses
`status: "paid"` or `"partial"` on purpose. Use `action: "payment"` — it runs the
dashboard's own `record_invoice_payment()`, which writes the payment row, rolls
`amount_paid` up, flips the status and writes the matching `income` row the
revenue charts read. It is idempotent on `reference`, so a retried call cannot
double-charge. Setting the status by hand leaves the invoice and the revenue
charts disagreeing, which is the worst kind of wrong.

**Editing a price is not publishing it.** `framestudio_price` `update` changes the
working list; the website reads a snapshot written by `publish`. An edited card
reports `state: "changed"` — *saved, not on the site*. `published` answers the
different question "what does the site show right now". Never tell the owner a
price is live because you saved it.

**Publishing content is a capability, not a field.** `blog.update` /
`portfolio.update` with `published: true` is the transition the database
re-checks against `blog:publish` / `portfolio:publish`. New posts arrive as
drafts. If it refuses, the person lacks the capability — that is the correct
answer, not a bug.

**Jobs move only forward, and only legally.** `framestudio_job` `status` accepts
`draft → assigned → accepted → working → delivered → approved`, plus `changes`
back to `working` and `cancelled` from any open state. The error lists what is
legal from here. Editing a brief after the assignee accepted it bumps
`briefVersion` and they see a "re-read" banner — intended, not an error.

**Reassigning resets the job.** `assign` to a different person sets an open job
back to `assigned` and clears seen/accepted/started/delivered, then writes a
decision comment. That is the database, not the tool; do not try to preserve the
stamps.

**Drafts are invisible to the assignee.** A `draft` job is filtered out of their
read path by RLS. Before telling anyone a brief is ready, run
`framestudio_team { action: "check_job_access", member, job }` — and treat "no"
as truth.

**Nothing sends notifications.** Assigning a job, publishing a price and
commenting all happen silently. If someone needs to know, say so; the MCP cannot
tell them.

## Gotchas worth knowing before they bite

- **`action` is the tool's own verb.** If a reused schema has a field called
  `action`, it is shadowed. Job criteria therefore take **`operation`**
  (`add` / `tick` / `untick` / `remove` / `replace`), not `action`.
- **A failure is `isError: true` now.** Earlier versions returned `Error: …` as
  a normal result and reported success. Check the flag; do not infer success
  from prose.
- **Personal tables act on the owner's records.** `focus`, `notification`,
  `timer` and `craftbook` rows belong to the dashboard owner, not to the MCP
  account, because their policy is `auth.uid() = user_id`. A task you create is
  the owner's task.
- **`find type=job` hides drafts** unless you pass `includeDrafts: true`.
  `find type=invoice overdue=true` means sent/partial/overdue — a draft was never
  sent, so it is not owed.
- **The identity is a real person.** Writes run as `mcp-bot@…`, so RLS and
  `jobs_guard()` apply exactly as they do in the UI. A tool cannot exceed the
  account's capabilities; if it refuses, that is the database's answer.
- **The workspace is single-tenant today.** `created_by` is now truthful (the
  bot), so "who did this" is answerable, but there is still one workspace.

## What it deliberately cannot do

Do not invent a workaround; say the thing is not built.

- No deletes for `income` or `expense` (update only).
- No job archive/delete, and no **time entries on a job** (`job_time_entries`).
- No invoice send/remind — that is the landing site's `POST /api/invoice-send`.
- No `studio_links` update or delete; no studio asset delete.
- No team member creation — accounts are issued by the dashboard's invite
  endpoint, the only thing holding the service-role key.
- No cross-workspace reads, and no raw SQL. For SQL use the Supabase tooling.

## When you are changing the server itself

`C:\Users\Administrator\projects\framestudio\framestudio-mcp-server`

- `src/lib/actions.ts` — `registerDomain()`, the flat-schema decision (a
  discriminated union renders as an *empty* JSON Schema, so the model sees a
  tool with no parameters: verified, do not "improve" it back to a union).
- `src/lib/kinds.ts` + `src/tools/read.ts` — the kinds, their projections and
  their filters.
- `src/lib/result.ts` — `flagFailures()` (sets `isError`) and the response budget
  (compact above 2KB, a hint block above 24KB).
- `src/tools/*.ts` — one file per domain; `getDb()` is the only client reads may
  use. `getMainClient()` bypasses RLS and is allowlisted to four personal tables
  plus the money RPC — a test fails if it spreads.

Before claiming a change works: `pnpm build && npm test`, then
`node scripts/verify-writes.mjs` (exercises every action against the real
database and cleans up), `node scripts/verify-read.mjs`,
`node scripts/verify-phase0.mjs`, `node scripts/verify-actor.mjs`. Measure the
surface with `node scripts/audit.mjs` — 25 tools today; a new per-table
`list_*` tool fails the contract test on purpose, because that shape is what put
91KB of rows on the wire.
