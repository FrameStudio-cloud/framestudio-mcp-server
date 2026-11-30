# FrameStudio MCP — audit and v2.0 plan

Written 2026-11-30. Every number below was measured against the running server
and the live database, not estimated. The harness is in `scripts/`
(`audit.mjs`, `latency.mjs`, `startup.mjs`, `bugs.mjs`, `surface.mjs`), added
untracked so this audit can be re-run after each change.

---

## 1. What the numbers actually are

| Measurement | Value | How |
|---|---|---|
| Tools registered | **115** | `scripts/audit.mjs` |
| Tool-definition payload sent to the model | **97,386 bytes ≈ 24,300 tokens** | same |
| of which input schemas | 54,661 chars (≈13,700 tokens) | same |
| of which descriptions | 14,656 chars (≈3,700 tokens) | same |
| Cold start, as configured (`tsx src/index.ts`) | **1,406 ms** to first `tools/list` | `scripts/startup.mjs` |
| Cold start, built (`node dist/index.js`) | 805 ms | same |
| First tool call on a cold socket | 1,659 ms | `scripts/latency.mjs` |
| Warm tool call | 180–660 ms | same |
| `list_focus_items` (default limit) | **29,999 bytes** for 44 rows | same |
| `list_jobs` limit 10 | **14,439 bytes for 2 rows** | same |
| One `jobs` row | 8,592 bytes (3,797 of it one markdown field) | direct query |
| Pretty-printing overhead (`JSON.stringify(…, null, 2)`) | **+13% to +29%** per response | direct query |

The two numbers that matter:

**24,300 tokens of tool definitions accompany every single request**, and
**one list call can dump 30KB into the conversation.**

## 2. Why it feels slow (ranked by how much they cost you)

### 2.1 The tool surface is 24k tokens — paid on every turn
115 tools, each with a multi-paragraph description and a fully expanded JSON
schema. This is not a one-time session cost: the definitions ride along with
every message, so each turn re-processes ~24k tokens before it can think about
your question. On a cached prefix this is cheap; on an uncached one it is
several seconds of prefill *per turn*, and it is the reason a trivial question
feels like waiting.

It also degrades *which* tool gets picked. Above roughly 20–30 tools, model
accuracy at picking the right one drops, and a wrong pick costs a round trip
(`list_jobs` instead of `get_job` → 14KB of the wrong thing → try again).

### 2.2 Responses are fat
`select *` on every domain, full markdown bodies in list endpoints, 2-space
pretty printing, and plumbing columns (`workspace_id`, `user_id`, `created_by`)
in every row. A *list* returns the whole brief — 3.8KB of `details` per job —
so `list_jobs` costs more than the model needs to answer anything a list is
for. `list_focus_items` at defaults is 30KB, roughly 7,400 tokens, for one
question.

### 2.3 Workflows are chatty
The surface is one tool per table-verb, so a real task is 5–8 model round trips
at ~0.5–3s each:

- "record that Benard paid invoice 4" → `list_invoices` → `get_invoice` →
  `update_invoice` → (and silently no payment row, see 3.2) → `get_invoice`
- "brief Lewis on the pricing page" → `list_team` → `create_job` →
  `check_job_access` → `update_job` (to add criteria it forgot)
- "publish the new price" → `list_pricing` → `update_pricing_item` ×n →
  `publish_pricing` → `get_published_pricing`

Nothing here is *wrong*; it is CRUD-shaped where the user thinks in intents.

### 2.4 Startup
opencode runs `tsx src/index.ts`, so every session transpiles 2,800 lines of
TypeScript before answering: 1.4s vs 0.8s built. It also means type errors
never block startup — `tsc` only runs when somebody remembers.

### 2.5 Errors look like success
Every handler catches and returns `{ content: [{ type: "text", text: "Error: …" }] }`
with **no `isError: true`**. MCP reports the call as successful. The model reads
prose, sometimes reports "done", sometimes retries. Failures are invisible to
the client's own error handling and to anything that logs tool outcomes.

## 3. Bugs and correctness defects (all reproducible)

### 3.1 Publishing is broken — `blog:publish` / `portfolio:publish` always fail
`enforce_publish_cap()` calls `team_can()`, and `team_permissions()` returns
`{}` when `auth.uid()` is null — which it is behind the secret key. Verified:

```
framestudio_create_blog   { published: true }
→ Error: You do not have permission to publish this (needs blog:publish) (42501)
```

So "write a blog post and publish it" cannot be done through this server at all.
`publish_pricing` is the only guarded write that got the owner-client treatment
(`getOwnerClient`). Jobs write through the owner client too. Blogs and portfolio
were never migrated, so the same class of bug is still live there.

### 3.2 Money truth is wrong
`amount_paid` and `invoice_payments` appear **zero times** in the whole server.
Consequences:

- `framestudio_update_invoice { status: "paid" }` writes `status` and `paid_at`
  but records no payment and no income row — so the invoice says paid and the
  revenue charts never see the money. The dashboard's own `record_invoice_payment`
  RPC is the correct path and is not used.
- `framestudio_dashboard_summary` computes `totalOutstanding` from a
  client-level income heuristic instead of `amount - amount_paid`, so partially
  paid invoices report wrong outstanding money.
- `totalRevenue` sums `income` only; an invoice marked paid with no income row
  is invisible revenue.

This is the most dangerous defect in the server: it is a money-reporting tool
that can silently disagree with the dashboard.

### 3.3 Search breaks on ordinary input
User text is interpolated straight into PostgREST's filter grammar. Verified:

```
list_clients { search: "Kariuki, John" }
→ Error: failed to parse logic tree ((name.ilike.%Kariuki, John%,…)) (PGRST100)

search_all { query: "Acme, Ltd" }
→ same failure
list_clients { search: "Acme (K) Ltd" } → []   (silently wrong, not an error)
```

A comma is a filter separator and a paren is a group. `pricing.ts` and
`studio.ts` already sanitise (`/[%,()]/g`); `clients.ts`, `search.ts` and
`focus.ts` do not. The fix is one shared helper, not five patches.

### 3.4 A secret key with manual filters is not a permission model
The server connects with the service credential (RLS bypassed) and relies on
`.eq("user_id", …)` written into each query by hand. **22 by-id operations have
no scope filter** — `get_client`, `update_client`, `delete_client`,
`get_invoice`, `update_invoice`, `get_blog`, `update_portfolio`,
`update_income`, `update_expense`, `get_craft_entry`, timer ops, and more. In a
single-owner workspace that is harmless; the moment there is a second workspace
those tools read and write across tenants. This is a design fault, not a typo:
nothing in the code can prevent the 116th tool from forgetting.

### 3.5 Smaller, still real
- `dashboard_summary` claims to count shops (`totalShops`) and never queries them.
- `keel.ts` hardcodes `{ starter: 1000, beta: 500, pro: 2000 }` — a second copy
  of `PLAN_MONTHLY_PRICES`. Change the plan price in the dashboard and renewal
  payments recorded from here are wrong.
- `renew_shop` and `lock_shop` call `admin_list_keel_shops` (the whole shop list)
  just to resolve one name — an extra round trip inside a write.
- `roster()` runs on every jobs tool call, and `get_job` runs it twice.
- `list_invoices { overdueOnly }` compares a date column against
  `new Date().toISOString()` (UTC), so an invoice due today reads overdue for a
  Nairobi user after 21:00. Every other place in the repo uses a local-date helper.
- No tests at all (`node_modules` excluded: 0 test files), two lockfiles
  (`package-lock.json` + `pnpm-lock.yaml`), and the README claims 108 tools while
  115 are registered. Version strings say 1.3.0 in both.

## 4. What to keep

Not everything is wrong, and the good parts should survive the rewrite:

- `.strict()` on every schema plus registering the schema itself (not `.shape`) —
  this is what caught my own bad `summary` parameter during this audit. Keep it,
  and add a test that fails if either half regresses.
- `getOwnerClient()` — minting a real JWT so RLS and triggers apply to MCP writes.
  This is the right idea and should be the *default* for any guarded write.
- The domain knowledge in the descriptions (jobs lifecycle, pricing
  edit-vs-publish, library "passed" semantics). That is the server's real value.
  It should be moved into `fs_help` and into error messages, not repeated in
  115 tool blurbs.
- `studio.ts`'s habit of explicit column lists, duplicate detection and URL
  repair — that is the pattern every domain should follow.
- Human-shaped result text ("Saved, not published: framestudio.co.ke still has
  the previous list") — excellent, keep it, just shorter.

---

## 5. v2.0 design

### 5.1 The three rules

1. **The surface is the work, not the schema.** One tool per thing a person
   asks for, not one per table-verb.
2. **Nothing reaches the model that it did not ask for.** Projection, budget,
   compact JSON, full record only on `get`.
3. **Every query carries an identity.** There is no code path that can build a
   query without a workspace scope and a declared actor (`read` or `act`).

### 5.2 Proposed surface: 12 tools (from 115)

**Situation — reads, designed to replace 5–6 list calls**

| Tool | Answers |
|---|---|
| `fs_today` | "what needs me today": overdue money, jobs waiting on you, deadlines ≤7d, shops expiring, unread notifications, running timers. One call, one screen. |
| `fs_search` | one query across clients, jobs, invoices, blogs, portfolio, pricing, library, team, shops, links. Grouped, capped, with the id needed to follow up. |
| `fs_get` | one record in full: `type` ∈ {client, job, invoice, blog, portfolio, price, shop, library, doc, asset, lead}, `ref` = uuid / `JB-0007` / `FS-INV-0007` / slug / exact name. |

**Work — writes, one tool per domain, `action` discriminated**

| Tool | Actions |
|---|---|
| `fs_client` | create, update, delete, stage |
| `fs_job` | create, update, assign, status, comment, criteria, time.start/stop/log |
| `fs_invoice` | create, update, send, **payment.record**, status, remind |
| `fs_price` | create, update, delete, publish, published |
| `fs_content` | blog.create/update/publish/unpublish, portfolio.create/update/publish/unpublish |
| `fs_shop` | renew, lock, unlock, plan, activity, payments |
| `fs_team` | list, roles, grant, revoke, set_role, suspend, check_job_access |
| `fs_studio` | doc/asset/link/library × create/update/delete |
| `fs_note` | focus create/update/status/delete, notifications read/read-all, timer start/stop/reset |

Plus `fs_help` (`type` → the legal field map and the rules for that domain), and
`fs_audit` (recent writes, who did what) — 14 total.

Why `action` instead of 115 names: one name per domain keeps the definition set
small and stable, and Zod discriminated unions already give per-action
validation. The cost is that a create branch still carries its fields inside a
bigger JSON schema — but it is ~10KB total instead of 54KB, and there is one
place to read rather than five descriptions that repeat each other.

If that feels too clever, the conservative variant is **~30 trimmed CRUD tools**
(same names, one-line descriptions, shared field schemas) — roughly 6–8k tokens.
That is plan B; it does not fix 2.3 (chatty workflows) or 5.1 rule 1.

### 5.3 Foundations to build first (these make the surface possible)

**`query(table, actor)` — the only way to reach the database.**
```ts
const db = query("jobs", "act");        // owner JWT: RLS + triggers apply
db.select(JOB_SUMMARY).eq("status", "delivered")
```
`query()` injects the workspace scope and throws if a mutation is attempted
through a `read` actor. Every tool is written against it, so a forgetful tool
fails at the seam instead of leaking a row. A static test greps for
`createClient(` / `.from(` outside `lib/db.ts` and fails the build.

**A response budget.**
- compact JSON (no `null, 2`), key order stable
- `fields` projection, default summary shapes per type
- `limit` default 20, hard max 100, byte cap 8KB per response
- truncated → `_showing 20 of 140; narrow the filter or pass offset_` + `next`
- pretty printing only behind `FS_DEBUG=1`

**An error contract.**
```ts
fail({ code: "FORBIDDEN_PUBLISH", fix: "Call fs_content action=publish; it runs as the owner.",
       detail: "needs blog:publish" })
```
→ `isError: true` plus a machine-readable `code`, so the client sees a failure,
and the model gets the fix without a second round trip. Zod failures are
formatted as "unknown field `summary`; valid fields: title, slug, excerpt, …".

**Idempotency and confirmation.**
- creates accept `requestKey`; the same key twice returns the first result
  instead of a duplicate row.
- deletes and publishes require `confirm: true` (and are refused wholesale when
  `FS_READONLY=1`).
- `dryRun: true` on destructive actions returns the diff that would be written.

**One money module.** Port the dashboard's `invoiceDoc.js` semantics:
`amount_paid` first, income heuristic only when no payment rows exist; payments
go through `record_invoice_payment` so `invoice_payments` + `income` are
written together. `fs_invoice action=payment.record` replaces
`update_invoice { status: paid }`, and `update_invoice` refuses to set `paid`
without a payment (it points at the right action instead).

**One publish path.** `runAsOwner()` wraps every write that touches a guarded
table (`jobs_guard`, `enforce_publish_cap`, `publish_pricing`). A preflight at
startup checks the JWT secret and, if missing, hides publish actions from the
tool descriptions rather than letting them fail at call time.

**Startup.** `node dist/index.js` in the opencode config, `prepare`/`prebuild`
script, and a `--check` mode that exits non-zero on a type error so `tsc` is a
real gate. Target: <300ms (lazy-import tool modules, don't build 115 Zod
schemas at import time when 14 are needed).

### 5.4 Response shapes worth designing once

`fs_today` — the one that makes the server feel fast:

```json
{
  "money": { "overdue": 2, "overdueKes": 12500, "dueThisWeek": 1,
             "items": [{ "ref": "FS-INV-0007", "client": "Acme", "balance": 6500, "dueIn": -3 }] },
  "jobs": { "waitingOnYou": 2, "sentBack": 1,
            "items": [{ "ref": "JB-0009", "title": "Pricing page", "status": "delivered", "by": "Benard" }] },
  "deadlines": [{ "what": "Keel docs review", "when": "2026-12-02" }],
  "shops": [{ "name": "Mama Njeri", "expiresIn": 4 }],
  "unread": 3,
  "timers": [{ "label": "Invoice editor", "running": "01:12:04" }]
}
```
Two calls (`fs_today` → `fs_get`) replace six to eight.

### 5.5 Performance targets

| | now | v2 target |
|---|---|---|
| tools | 115 | 14 |
| definition payload | 24,300 tokens | **<4,000** |
| `fs_today` (≈ `list_jobs` + `list_invoices` + `list_focus` + shops) | ~45KB / 6 calls | **<8KB / 1 call** |
| a "record a payment" task | 4 calls, money wrong | 1 call, money right |
| cold start | 1,406 ms | <300 ms |
| failures reported as success | always | never (`isError`) |

## 5.6 Authentication and identity (the team question)

**Decision: the JWT is the mechanism, but this server must never sign one.**

Today `getActorClient()` signs in as one account (or mints an HS256 token with
the project's legacy JWT secret). That works, and it is why jobs and pricing
respect the database's rules. It is also unfixable as a team model:

- the credential is shared, so the database cannot tell Lewis from Nathan — every
  MCP write is "mcp-bot";
- whoever holds the bot's password holds its capabilities, and the bot needs
  `*` today because the owner uses the MCP for everything;
- the minted-token path holds a secret that can mint **any `sub`**.

### What was proven (2026-11-30, `scripts/spike-handoff.mjs`)

The dashboard can hand a CLI a real session for a specific person, with no email
sent and no password shared:

```
admin.generateLink({ type: "magiclink", email })     -> hashed_token (56 chars)
verifyOtp({ token_hash, type: "magiclink" })         -> session, sub = that user
```

Measured against `kamaunathaniel04@gmail.com`:

| | |
|---|---|
| sub | `4b6c2b80…` (Nathan, not the caller) |
| access token TTL | 60 min, refresh token present |
| exchange | 304 ms, anon key only |
| `get_my_access()` as him | `active`, `isOwner: false`, `developer`, **28 capabilities** |
| reuse of the hash | refused — *"Email link is invalid or has expired"* |
| admin controls | `signOut(jwt, scope)` only; no per-session revoke |

That last row settles revocation: `scope: "others"` kills every session except
the one calling it, so a Disconnect button signed in as the user can revoke the
MCP's session while leaving their browser alone — and it also signs out their
phone. Precision comes from a heartbeat the MCP honours; the admin call is the
guarantee.

### The cheaper path, and why it is blocked

Supabase advertises an OAuth 2.1 server on this project
(`/auth/v1/.well-known/openid-configuration`): `authorization_code` +
`refresh_token`, PKCE `S256`, `offline_access`, and `token_endpoint_auth_methods`
including **`none`** — i.e. a public client, which is exactly a CLI.

If it were enabled, the whole custom layer disappears: no `mcp_connections`
table, no device endpoints, no `/connect` page, no magic-link handshake — the
CLI does PKCE against a loopback port and Supabase renders login and consent.

It is disabled. Every OAuth endpoint answers
`{"error_code":"feature_disabled","msg":"OAuth server is disabled"}`, and there
is no `registration_endpoint`, so clients must be registered in the Supabase
dashboard rather than through an API.

**So: enable it in Supabase (Auth settings) and this design gets much smaller.
If it cannot be enabled, the spike above is the fallback, already proven.**


### Three identities, one issuer

| Identity | Who | Token | Used by |
|---|---|---|---|
| **Person** | a real teammate | GoTrue access token from their own sign-in | `fs-mcp login` on their machine |
| **Service** | a robot teammate, e.g. `mcp-bot@` | GoTrue token, role `mcp-service` | hosted agents, cron, the assistant, Vercel |
| **Nothing else** | — | — | the secret key leaves the MCP entirely |

The MCP becomes a client of the same auth every human uses. `fs-mcp login`
takes an email and password (or opens the browser for Google/magic link), the
refresh token goes into `~/.secrets/fs-mcp/<email>.json` with owner-only
permissions, and the process refreshes it in memory. No custom token endpoint,
no shared secret, and `Authorization: Bearer <their token>` is forwarded to
PostgREST so **RLS and `team_can()` see the real person**.

### What that gives you for free

Everything the dashboard already enforces, with no second implementation:

- A developer assigned a job can accept / start / deliver it, and
  **cannot** approve it — `jobs_guard()` decides, from their `sub`.
- A writer with `blog:publish` can publish a post; one without it gets a
  refusal that names the missing capability. The `42501` I reproduced in §3.1
  *is the correct answer* once the token is real — it only looks like a bug
  today because the token pretends to be the owner while holding no caps.
- **Pause** on `/team` (`status = 'suspended'`) makes `team_permissions()`
  return `{}` and every write fails immediately. Revocation already exists —
  you just have to stop minting tokens that bypass it.
- `get_my_access()` becomes the honest answer to "what can I do here", so
  `fs_help` can show a person their own available actions instead of guessing.

### What the MCP still owns (and what it must not)

Keep it to an honest preflight, not a permission matrix:

```ts
const access = await whoAmI();           // get_my_access()
if (access.mustChangePassword) fail("Set your password in the dashboard first — until then the database refuses everything.")
if (access.status !== "active") fail("This account is suspended.")
```

Then let the database answer. A refused action returns:

```json
{ "code": "FORBIDDEN", "needs": "pricing:publish",
  "fix": "Ask the owner to grant pricing:publish to your role, or to you personally on /team." }
```

Do **not** re-implement `team_permissions()` in TypeScript — `team.ts` already
does (`effectiveCaps`), and it will drift from the function it mirrors. With
per-person tokens you can delete it and ask the database instead.

### Status (2026-11-30)

Provisioned: `mcp-bot@framestudio.co.ke`, status `active`, no temporary-password
flag, capabilities `["*"]` through the seeded **Owner** role, workspace resolves
to the owner's. Sign-in path 1 is live in `~/.secrets/fs-mcp-email` +
`fs-mcp-password` and wired into the opencode MCP environment.

That is broader than this section argues for: `*` includes the deletes, so the
MCP can remove a client or an invoice. Narrowing it to `jobs:*`,
`blog:publish`, `portfolio:publish`, `pricing:publish`, `invoices:create`,
`invoices:update` and `studio:edit` is the follow-up, and it is a `/team` change
rather than a code change — no tool needs to know.

### Two rules for teammates

1. **Give people a capability, never a token.** "Benard may publish prices" is
   `pricing:publish` on his role or as a per-person grant in `/team`. Anything
   else means he is you.
2. **One install, one credential.** GoTrue rotates refresh tokens and detects
   reuse: two machines sharing one refresh token will log each other out at
   random. Per person on their laptop, a separate robot row for anything hosted.

That also means a `co-owner` role is now a real decision rather than a
workaround: if someone should genuinely do everything, create the role with
`*` and accept it includes `clients:delete` — as `docs/AGENTS.md` already lists
under the remaining team gaps.

### Sequencing (important)

Do **not** split this from the foundation work. v1 has
`AUTH_USER_ID = "3c758dfd…"` hardcoded into ~every query
(`.eq("user_id", AUTH_USER_ID)`, `.eq("workspace_id", AUTH_USER_ID)`). The
moment the token stops being the owner, those filters make every read return
nothing for a teammate — the same class of silent emptiness as a policy that
looks right. So:

- **Phase 0** keeps the owner JWT and only fixes the bugs in §3. Switching
  identity there would produce a server that returns empty lists for exactly
  the people it is meant to serve.
- **Phase 1** lands `query(table, actor)` **and** per-person tokens together:
  scope comes from RLS, `actor` decides read vs act, and the hardcoded id is
  deleted in the same commit.

### Later, when it becomes a remote server (Phase 5)

MCP's authorization spec for HTTP transport is OAuth 2.1 with a bearer token
and resource metadata; Supabase Auth can act as the authorization server for a
remote MCP. At that point the browser flow replaces `fs-mcp login`, the server
verifies tokens against the project's JWKS instead of holding anything, and
each request carries the caller. Verify the project's current Auth/JWT signing
settings before committing to that shape — that part of Supabase has been
moving, and the local design above does not depend on it.

## 6. Phases

**Phase 1 — foundation. Done 2026-11-30 (commit follows this doc).**

What landed:

- **One client: `getDb()`.** When `FS_MCP_EMAIL`/`FS_MCP_PASSWORD` are set it is
  that person's GoTrue session, so **RLS scopes every read and write** and the
  hardcoded `.eq("workspace_id", AUTH_USER_ID)` / `.eq("user_id", …)` filters are
  gone from every workspace table. Without credentials it falls back to the
  service key so reads keep working.
- **The allowlist is now real.** `getMainClient()` (which bypasses RLS) may only
  appear in four files — `notifications`, `timers`, `craftbook`, `focus` — where
  the policy is `auth.uid() = user_id` and a proxy identity can never satisfy it,
  plus `finances` for the `service_role`-only money RPC. A test fails if it
  spreads.
- **`AUTH_USER_ID` is contained** to those same files (`supabase.ts` keeps it for
  the minted-token fallback only).
- **Response budget.** Above 2KB a JSON payload is re-serialised compact; above
  24KB a second content block says how to ask for less. Measured over one sweep
  of 39 read tools: **124,763 bytes saved**, no tool grew. The hint goes in a
  second block because appending it to the JSON made the payload unparseable —
  the snapshot harness caught that.
- **Tests that hold the line** (`npm test`, 15 assertions, no network):
  every tool namespaced and documented, `tools/list` under a 110KB ratchet, no
  RLS bypass outside the allowlist, the hardcoded id contained, failures flagged,
  thrown handlers surfaced, compaction valid, filter/plan/date/error units.

Verified: 39/39 read tools return identical rows and error states through the
bot's session (baseline captured before the change), 11/11 phase-0 checks,
5/5 actor checks, 15/15 unit+contract tests.

**Phase 2 — read surface. Done 2026-11-30.**

`framestudio_today`, `framestudio_find` and `framestudio_get` replace 24
per-table read tools; they leave the surface when `FS_COMPAT=0` (which is now
set in the opencode config). 119 tools / 102KB → 95 tools / 82KB, and a question
that took five list calls takes one.

- `today` is the one that is felt: money overdue and due soon, jobs awaiting
  review, jobs sent back, deadlines in the window, expiring shops, unread,
  running timers — in one call, ~560 bytes.
- `find` is typed with per-kind filters, and **refuses a filter it cannot honour
  by name** rather than ignoring it. A uuid column (job client/assignee)
  resolves a name first and says so when the name is ambiguous.
- `get` resolves uuid, `JB-0007`, `FS-INV-0007`, slug and exact name, and lists
  the candidates when a name matches more than one row.
- Personal tables (focus, notifications, timers, craftbook) are read on the
  owner's behalf with the service key, because their policy is
  `auth.uid() = user_id` and the MCP is not that user. `read.ts` joins that
  allowlist, with the reason written down.

Verified: `scripts/verify-read.mjs` 16/16 — including `find` returning the same
row ids as the tool it replaces (clients, invoices, focus), the money decoration,
a refused filter naming the legal ones, and the lean surface dropping exactly the
24 names with no ghosts. `npm test` grew to 17 (the superseded list is checked
against the real surface, so a typo cannot leave a tool behind).

**Phase 3a — write surface. Done 2026-11-30.**

Jobs (6 tools), invoices (3), clients (3) and focus (4) collapsed into one tool
each with an `action`: 95 → 83 tools, 82KB → 78KB, 19.5k tokens.

- `framestudio_job` — create / update / assign / status / comment / criteria
- `framestudio_invoice` — create / update / payment (the money path, unchanged)
- `framestudio_client` — create / update / delete
- `framestudio_focus` — create / update / status / delete

The flat-schema decision is the interesting part: a discriminated union
validates well but renders as an empty JSON Schema, so the model would see a
parameterless tool. Each action is re-validated against its own strict schema
instead, which keeps the good errors ("create — title: Required",
"nonsense does not belong to action create").

Two collisions found while converting, both fixed:
  - `UpdateJobCriteriaSchema` used `action` for its own sub-verb, which the
    tool-level `action` shadows. It is `operation` now.
  - the phase-0/read verification scripts still called deleted tool names, so
    they were rewritten against the new surface rather than deleted.

Verified: `scripts/verify-writes.mjs` 21/21 — every action exercised against the
real database and removed again (job create/update/criteria/comment/status +
delete, client create/update/delete, focus create/status/delete, invoice
create/update + the paid guard), plus the validation contract at the door.

**Phase 3b — the whole surface. Done 2026-11-30.**

Every domain is now one tool with an `action`. 115 → 25 tools, 97KB → 49KB,
24,300 → 12,200 tokens of definitions per turn.

| domain | tools | became |
|---|---|---|
| keel (5 files) | 27 | 2 (`framestudio_keel`, `framestudio_keel_content`) |
| studio | 12 | 1 |
| blogs + portfolio | 11 | 1 (`framestudio_content`) |
| pricing | 7 | 1 |
| team | 6 | 1 |
| timers | 5 | 1 |
| craftbook | 4 | 1 |
| links | 4 | 1 |
| notifications | 4 | 1 |
| diagrams | 3 | 1 |
| agents | 3 | 0 (read-only; `find type=agent|lead|conversation`) |

Two things were deleted rather than collapsed, deliberately: blogs.ts and
portfolio.ts became `framestudio_content`, and agents.ts had nothing to write —
a domain wrapping three read tools would have been one tool with no actions, so
the reason is written where the file used to be.

`src/lib/superseded.ts` is now empty: with nothing left to hide, `FS_COMPAT` is a
no-op kept only so the mechanism is there if a per-table tool returns. The
contract test replaced it with a stronger ratchet — **no `framestudio_list_*`
tool may exist**, and the only `get_*` tools are `framestudio_get` and
`framestudio_get_job`.

Two pieces of infrastructure debt paid while doing this:
  - `tsc` does not delete removed outputs, so a stale `dist/tools/blogs.js` kept
    deleted tools alive and the suite passed over them. `dist` is cleaned before
    measuring now; the clean build is what exposed it.
  - every harness script carried its own copy of the module list and had gone
    stale three times. One `scripts/_modules.mjs` now, imported by the tests too.

Verified: 71 checks — `verify-phase0` 11/11, `verify-actor` 5/5, `verify-read`
17/17, `verify-writes` 21/21, `npm test` 17/17.

**Phase 4 is now small and it is all trimming:** descriptions are 3,840 of the
12,200 tokens, so the next win is prose rather than structure; the income/expense
pair could join a `framestudio_money` domain; and `team.ts effectiveCaps()`
should be replaced with `get_my_access()` run as the member.


**Phase 0 — stop the bleeding (½ day). Patch v0.2 on the current surface.**
1. `isError: true` on every catch. 2. route blog/portfolio publishing through
`getOwnerClient`. 3. `amount_paid` in outstanding maths; `fs_invoice` payment
via the RPC; refuse `status: paid` without a payment. 4. shared `sanitise()`
for every PostgREST text filter. 5. scope the 22 unscoped by-id ops. 6. delete
the hardcoded plan prices, read `keel_shops.plan` → one constant module.
7. point opencode at `dist/`. 8. one lockfile. 9. count shops in
`dashboard_summary`.

**Phase 1 — foundation (1–2 days).** `lib/db.ts` (`query`/`runAsOwner`),
response budget, error contract, idempotency/confirm, `node:test` harness with
the in-memory transport, a `tools/list` byte-budget test, a static no-unscoped-query
test, and a fixture DB (a Neon branch or a local Supabase) so tools can be tested
without touching production.

**Phase 2 — read surface (2 days).** `fs_today`, `fs_search`, `fs_get`. Delete
the 45 read tools. Keep old names as one-line aliases behind `FS_COMPAT=1`.

**Phase 3 — write surface (3–4 days).** One domain per day: `fs_job`,
`fs_invoice` + money, `fs_content` + publishing, `fs_price`, `fs_shop`,
`fs_studio`, `fs_team`, `fs_note`. Each ships with its `fs_help` entry and its
contract tests.

**Phase 4 — retire v1 (½ day).** Default surface = 14 tools. `FS_COMPAT=1`
serves aliases for one release. Re-run `scripts/audit.mjs` and publish the
before/after numbers in the README.

**Phase 5 — optional, and probably worth it.** Host it as a remote MCP server
(one Vercel function over Streamable HTTP) so the phone, the landing site's
agents and other machines share it instead of needing the JWT secret and a
local Node install. That also removes cold start from your side entirely.

## 7. Risks and how to hold them

- **A generic `fs_get` loses per-type clarity.** Mitigate: `fs_help` returns the
  field map per type, and `fs_get` returns the type's canonical shape, not raw SQL.
- **Discriminated unions bloat the schema.** Measure with `audit.mjs` before
  committing; if `fs_job` alone exceeds 3KB, split it into `fs_job` + `fs_job_time`.
- **Backwards compatibility.** Old names must keep working for one release, so the
  server temporarily carries both surfaces — `FS_COMPAT=1` keeps that opt-in and
  out of the default payload.
- **The owner JWT is a real credential.** It lives in `~/.secrets` today; keep it
  out of the repo, document rotation, and prefer a dedicated
  `mcp-service` team member with exactly `jobs:*`, `blog:publish`,
  `portfolio:publish`, `pricing:publish` over the owner identity — so the MCP can
  never do more than a service account should.
- **Two sessions edit this repo.** v2 work should land on a branch, new files
  first, and `src/tools/focus.ts` + `src/utils.ts` already carry uncommitted work
  from someone else (a `workspace_id` fix on focus inserts and a better
  `handleError`) — that work is good, it should be committed before the rewrite
  starts so it is not lost in the move.
