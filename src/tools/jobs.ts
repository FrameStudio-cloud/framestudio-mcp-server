import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { randomUUID } from "node:crypto";
import { getMainClient, getOwnerClient } from "../supabase.js";
import {
  ListJobsSchema,
  GetJobSchema,
  CreateJobSchema,
  UpdateJobSchema,
  AssignJobSchema,
  ChangeJobStatusSchema,
  AddJobCommentSchema,
  UpdateJobCriteriaSchema,
} from "../schemas.js";
import { toCamelCase, handleError, AUTH_USER_ID } from "../utils.js";

/**
 * Jobs are the assignment surface: a brief handed to one person, reviewed by
 * the owner. Two things make this domain different from every other one in
 * this server:
 *
 *   1. `jobs_guard()` is a TRIGGER, not an RLS policy. A request made with the
 *      secret key still runs it, and it decides permission by calling
 *      auth.uid() - which is NULL without a JWT. So reads use the secret key
 *      and writes use `getOwnerClient()`, which acts as a real user so the
 *      database applies the same rules it applies to the dashboard.
 *   2. Assignment grants no permission. Handing someone a job they cannot
 *      read is the single most common way this goes wrong, so every assign
 *      result says so and points at the check to run.
 */

type Criteria = { id: string; text: string; done: boolean };
type Member = { user_id: string; email: string; name: string | null };

// Mirrors REVIEW_MOVES in the dashboard's src/lib/jobs.js. The database is the
// authority; this only stops us offering a move that will be refused.
const REVIEW_MOVES: Record<string, string[]> = {
  draft: ["assigned", "cancelled"],
  assigned: ["accepted", "cancelled"],
  accepted: ["working", "cancelled"],
  working: ["delivered", "cancelled"],
  changes: ["working", "cancelled"],
  delivered: ["approved", "changes", "working", "cancelled"],
  approved: ["working"],
  cancelled: ["assigned"],
};

function jobRef(numberSeq: number | null | undefined): string {
  return `JB-${String(numberSeq ?? 0).padStart(4, "0")}`;
}

/** Local date, not UTC: a Kenyan user at 22:00 would otherwise get yesterday. */
function todayISO(): string {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 10);
}

function normalizeCriteria(input: unknown): Criteria[] {
  if (!Array.isArray(input)) return [];
  return input.map((item) => {
    if (typeof item === "string") return { id: randomUUID(), text: item, done: false };
    const row = item as { id?: string; text: string; done?: boolean };
    return { id: row.id ?? randomUUID(), text: row.text, done: Boolean(row.done) };
  });
}

async function roster(db: ReturnType<typeof getMainClient>): Promise<Member[]> {
  const { data, error } = await db
    .from("team_members")
    .select("user_id,email,name")
    .eq("workspace_id", AUTH_USER_ID);
  if (error) throw error;
  return ((data ?? []) as Member[]).filter((m) => m.user_id);
}

async function findMember(
  db: ReturnType<typeof getMainClient>,
  who: string
): Promise<Member | null> {
  const people = await roster(db);
  const needle = who.trim().toLowerCase();
  return (
    people.find((m) => (m.email ?? "").toLowerCase() === needle) ??
    people.find((m) => (m.name ?? "").toLowerCase() === needle) ??
    people.find((m) => (m.name ?? "").toLowerCase().includes(needle)) ??
    null
  );
}

/** Resolve "JB-0007" or a uuid to a row. Reads, so the secret key is fine. */
async function loadJob(db: ReturnType<typeof getMainClient>, ref: string) {
  const isRef = /^jb[- ]?0*\d+$/i.test(ref.trim());
  const query = db.from("jobs").select("*").eq("workspace_id", AUTH_USER_ID);
  const { data, error } = isRef
    ? await query.eq("number_seq", Number(ref.replace(/\D/g, ""))).maybeSingle()
    : await query.eq("id", ref).maybeSingle();
  if (error) throw error;
  if (!data) throw new Error(`No job matches "${ref}" in this workspace.`);
  return data;
}

async function decorate(
  db: ReturnType<typeof getMainClient>,
  rows: Record<string, unknown>[]
) {
  const people = await roster(db);
  const byId = new Map(people.map((p) => [p.user_id, p]));
  return rows.map((row) => {
    const person = row.assigned_to ? byId.get(row.assigned_to as string) : undefined;
    const criteria = (row.criteria as Criteria[] | null) ?? [];
    return {
      ...toCamelCase(row),
      ref: jobRef(row.number_seq as number),
      assigneeName: person?.name ?? null,
      assigneeEmail: person?.email ?? null,
      criteriaDone: criteria.filter((c) => c.done).length,
      criteriaTotal: criteria.length,
    };
  });
}

function briefWarning(versionBefore: number, versionAfter: number): string {
  return versionAfter > versionBefore
    ? `\n\nbriefVersion ${versionBefore} -> ${versionAfter}. The assignee sees a re-read banner: editing an accepted brief is a new version, not a silent rewrite.`
    : "";
}

export function registerJobTools(server: McpServer) {
  server.registerTool(
    "framestudio_list_jobs",
    {
      title: "List Jobs",
      description: `List assignment briefs with their status, assignee and criteria progress. Drafts are excluded unless includeDrafts is set. Use framestudio_get_job for the full brief and thread.`,
      inputSchema: ListJobsSchema.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        let query = db.from("jobs").select("*").eq("workspace_id", AUTH_USER_ID);

        if (params.status?.length) query = query.in("status", params.status);
        if (!params.includeDrafts) query = query.neq("status", "draft");
        if (params.priority) query = query.eq("priority", params.priority);
        if (params.clientId) query = query.eq("client_id", params.clientId);
        if (params.search) query = query.ilike("title", `%${params.search}%`);
        if (params.unassigned) query = query.is("assigned_to", null);
        if (params.assignee) {
          const person = await findMember(db, params.assignee);
          if (!person) throw new Error(`No team member matches "${params.assignee}".`);
          query = query.eq("assigned_to", person.user_id);
        }
        if (params.overdue) {
          query = query
            .lt("due_date", todayISO())
            .not("status", "in", '("approved","cancelled")');
        }

        const { data, error } = await query
          .order("due_date", { ascending: true, nullsFirst: false })
          .order("created_at", { ascending: false })
          .range(params.offset, params.offset + params.limit - 1);
        if (error) throw error;

        const rows = await decorate(db, (data ?? []) as Record<string, unknown>[]);
        return {
          content: [
            {
              type: "text",
              text: rows.length
                ? JSON.stringify(rows, null, 2)
                : "_No jobs match those filters._",
            },
          ],
        };
      } catch (e) {
        return { content: [{ type: "text", text: handleError(e) }] };
      }
    }
  );

  server.registerTool(
    "framestudio_get_job",
    {
      title: "Get Job",
      description: `One brief in full: summary, details, how-to instructions, criteria, thread comments, status, assignee, and which moves are legal next. Accepts a uuid or a JB-0007 reference.`,
      inputSchema: GetJobSchema.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        const job = await loadJob(db, params.job);
        const [decorated] = await decorate(db, [job as Record<string, unknown>]);

        const { data: comments, error } = await db
          .from("job_comments")
          .select("id,kind,body,author_id,created_at")
          .eq("job_id", job.id)
          .order("created_at", { ascending: true });
        if (error) throw error;

        const people = await roster(db);
        const byId = new Map(people.map((p) => [p.user_id, p]));
        const thread = ((comments ?? []) as Record<string, unknown>[]).map((c) => ({
          ...toCamelCase(c),
          author: byId.get(c.author_id as string)?.name ?? "system",
        }));

        const legal = REVIEW_MOVES[job.status] ?? [];
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                { job: decorated, nextStatuses: legal, comments: thread },
                null,
                2
              ),
            },
          ],
        };
      } catch (e) {
        return { content: [{ type: "text", text: handleError(e) }] };
      }
    }
  );

  server.registerTool(
    "framestudio_create_job",
    {
      title: "Create Job",
      description: `Write a brief and hand it to someone. Provide title plus whatever of summary, details (the what), instructions (the how, including what NOT to do) and criteria you have. With an assignee the job is published as 'assigned'; without one it stays a draft only the owner can see. No notification is sent - tell the person out of band.`,
      inputSchema: CreateJobSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (params) => {
      try {
        const reader = getMainClient();
        const db = getOwnerClient(AUTH_USER_ID);

        let assigneeId: string | null = null;
        if (params.assignee) {
          const person = await findMember(reader, params.assignee);
          if (!person) {
            throw new Error(
              `No team member matches "${params.assignee}". Run framestudio_list_team to see who exists.`
            );
          }
          assigneeId = person.user_id;
        }

        const row: Record<string, unknown> = {
          title: params.title,
          summary: params.summary ?? null,
          details: params.details ?? null,
          instructions: params.instructions ?? null,
          criteria: normalizeCriteria(params.criteria),
          priority: params.priority ?? "medium",
          due_date: params.dueDate ?? null,
          estimate_hours: params.estimateHours ?? null,
          assigned_to: assigneeId,
          client_id: params.clientId ?? null,
          status: params.status ?? (assigneeId ? "assigned" : "draft"),
        };

        const { data, error } = await db.from("jobs").insert(row).select().single();
        if (error) throw error;

        const [job] = await decorate(reader, [data as Record<string, unknown>]);
        const notes = [
          `Created ${job.ref} [${job.status}]${job.assigneeName ? ` for ${job.assigneeName}` : ""}.`,
          assigneeId
            ? "Nobody is notified automatically - tell them it exists. Then confirm they can actually read it: framestudio_check_job_access."
            : "It is a draft: only the owner can see it until it is assigned.",
        ];
        return { content: [{ type: "text", text: `${notes.join(" ")}\n\n${JSON.stringify(job, null, 2)}` }] };
      } catch (e) {
        return { content: [{ type: "text", text: handleError(e) }] };
      }
    }
  );

  server.registerTool(
    "framestudio_update_job",
    {
      title: "Update Job",
      description: `Edit a brief's fields. Only pass what changes. Editing a brief that was already accepted bumps briefVersion, which the assignee sees as a "re-read before continuing" banner - that is intended, not an error.`,
      inputSchema: UpdateJobSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const reader = getMainClient();
        const db = getOwnerClient(AUTH_USER_ID);
        const before = await loadJob(reader, params.job);

        const patch: Record<string, unknown> = {};
        if (params.title !== undefined) patch.title = params.title;
        if (params.summary !== undefined) patch.summary = params.summary;
        if (params.details !== undefined) patch.details = params.details;
        if (params.instructions !== undefined) patch.instructions = params.instructions;
        if (params.criteria !== undefined) patch.criteria = normalizeCriteria(params.criteria);
        if (params.priority !== undefined) patch.priority = params.priority;
        if (params.dueDate !== undefined) patch.due_date = params.dueDate;
        if (params.estimateHours !== undefined) patch.estimate_hours = params.estimateHours;
        if (params.clientId !== undefined) patch.client_id = params.clientId;

        if (Object.keys(patch).length === 0) {
          throw new Error("Nothing to change: pass at least one field.");
        }

        const { data, error } = await db
          .from("jobs")
          .update(patch)
          .eq("id", before.id)
          .select()
          .single();
        if (error) throw error;

        const [job] = await decorate(reader, [data as Record<string, unknown>]);
        return {
          content: [
            {
              type: "text",
              text: `Updated ${job.ref}.${briefWarning(
                Number(before.brief_version ?? 1),
                Number(data.brief_version ?? 1)
              )}\n\n${JSON.stringify(job, null, 2)}`,
            },
          ],
        };
      } catch (e) {
        return { content: [{ type: "text", text: handleError(e) }] };
      }
    }
  );

  server.registerTool(
    "framestudio_assign_job",
    {
      title: "Assign Job",
      description: `Hand a brief to a person, or unassign with null. Reassigning resets an open job to 'assigned' and clears seen/accepted/started/delivered stamps - the database does that, so a card never claims the new person read a brief they never opened. It also writes a decision comment to the thread.`,
      inputSchema: AssignJobSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const reader = getMainClient();
        const db = getOwnerClient(AUTH_USER_ID);
        const before = await loadJob(reader, params.job);

        let assigneeId: string | null = null;
        let personName = "nobody";
        if (params.assignee) {
          const person = await findMember(reader, params.assignee);
          if (!person) throw new Error(`No team member matches "${params.assignee}".`);
          assigneeId = person.user_id;
          personName = person.name ?? person.email;
        }

        const { data, error } = await db
          .from("jobs")
          .update({ assigned_to: assigneeId })
          .eq("id", before.id)
          .select()
          .single();
        if (error) throw error;

        const [job] = await decorate(reader, [data as Record<string, unknown>]);
        const reset =
          assigneeId && before.status !== "draft" && before.assigned_to !== assigneeId
            ? "\n\nThe database reset this job to 'assigned' and cleared the previous person's stamps."
            : "";
        return {
          content: [
            {
              type: "text",
              text: `${jobRef(before.number_seq as number)} is now with ${personName}.${reset}\n\nNo notification is sent. Confirm they can read it: framestudio_check_job_access with member="${params.assignee ?? ""}" job="${jobRef(before.number_seq as number)}".\n\n${JSON.stringify(job, null, 2)}`,
            },
          ],
        };
      } catch (e) {
        return { content: [{ type: "text", text: handleError(e) }] };
      }
    }
  );

  server.registerTool(
    "framestudio_change_job_status",
    {
      title: "Change Job Status",
      description: `Move a job along its lifecycle. Only legal moves are accepted; the error lists what is legal from here. This tool acts as the owner (reviewer), so approve / request changes / cancel are available here.`,
      inputSchema: ChangeJobStatusSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const reader = getMainClient();
        const db = getOwnerClient(AUTH_USER_ID);
        const before = await loadJob(reader, params.job);

        const legal = REVIEW_MOVES[before.status] ?? [];
        if (!legal.includes(params.status)) {
          throw new Error(
            `${jobRef(before.number_seq as number)} is '${before.status}'; legal next statuses are: ${
              legal.length ? legal.join(", ") : "none"
            }.`
          );
        }

        const { data, error } = await db
          .from("jobs")
          .update({ status: params.status })
          .eq("id", before.id)
          .select()
          .single();
        if (error) throw error;

        if (params.note) {
          const { error: commentError } = await db.from("job_comments").insert({
            job_id: before.id,
            kind: "note",
            body: params.note,
          });
          if (commentError) {
            return {
              content: [
                {
                  type: "text",
                  text: `Status changed to ${params.status}, but the note failed: ${commentError.message}`,
                },
              ],
            };
          }
        }

        const [job] = await decorate(reader, [data as Record<string, unknown>]);
        return {
          content: [
            {
              type: "text",
              text: `${jobRef(before.number_seq as number)}: ${before.status} -> ${params.status}.\n\n${JSON.stringify(job, null, 2)}`,
            },
          ],
        };
      } catch (e) {
        return { content: [{ type: "text", text: handleError(e) }] };
      }
    }
  );

  server.registerTool(
    "framestudio_add_job_comment",
    {
      title: "Comment On Job",
      description: `Write to a job thread. kind='question' when blocked, 'decision' when the brief has changed and the assignee must know, 'note' otherwise. The thread is the record: a decision that only exists in chat did not happen.`,
      inputSchema: AddJobCommentSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (params) => {
      try {
        const reader = getMainClient();
        const db = getOwnerClient(AUTH_USER_ID);
        const job = await loadJob(reader, params.job);

        const { data, error } = await db
          .from("job_comments")
          .insert({ job_id: job.id, kind: params.kind, body: params.body })
          .select()
          .single();
        if (error) throw error;

        return {
          content: [
            {
              type: "text",
              text: `Comment added to ${jobRef(job.number_seq as number)} as ${params.kind}.\n\n${JSON.stringify(toCamelCase(data), null, 2)}`,
            },
          ],
        };
      } catch (e) {
        return { content: [{ type: "text", text: handleError(e) }] };
      }
    }
  );

  server.registerTool(
    "framestudio_update_job_criteria",
    {
      title: "Update Job Criteria",
      description: `Add, tick, untick or remove acceptance criteria. Ticking is progress, not a rewrite: it never bumps briefVersion. Match an item by id, or by text if the id is unknown.`,
      inputSchema: UpdateJobCriteriaSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const reader = getMainClient();
        const db = getOwnerClient(AUTH_USER_ID);
        const job = await loadJob(reader, params.job);
        let criteria = normalizeCriteria(job.criteria);

        const locate = () =>
          criteria.findIndex((c) =>
            params.id ? c.id === params.id : c.text.toLowerCase() === (params.text ?? "").toLowerCase()
          );

        switch (params.action) {
          case "add": {
            if (!params.text) throw new Error("action=add needs text.");
            criteria.push({ id: randomUUID(), text: params.text, done: false });
            break;
          }
          case "tick":
          case "untick": {
            const index = locate();
            if (index < 0) throw new Error("No criterion matches that id or text.");
            criteria[index] = { ...criteria[index], done: params.action === "tick" };
            break;
          }
          case "remove": {
            const index = locate();
            if (index < 0) throw new Error("No criterion matches that id or text.");
            criteria.splice(index, 1);
            break;
          }
          case "replace": {
            if (!params.items?.length) throw new Error("action=replace needs items.");
            criteria = normalizeCriteria(params.items);
            break;
          }
        }

        const { data, error } = await db
          .from("jobs")
          .update({ criteria })
          .eq("id", job.id)
          .select()
          .single();
        if (error) throw error;

        const done = criteria.filter((c) => c.done).length;
        return {
          content: [
            {
              type: "text",
              text: `${jobRef(job.number_seq as number)} criteria: ${done}/${criteria.length} ticked.\n\n${JSON.stringify(criteria, null, 2)}`,
            },
          ],
        };
      } catch (e) {
        return { content: [{ type: "text", text: handleError(e) }] };
      }
    }
  );
}
