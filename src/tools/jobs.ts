import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { randomUUID } from "node:crypto";
import type { z } from "zod";
import { getActorClient, getDb } from "../supabase.js";
import {
  GetJobSchema,
  CreateJobSchema,
  UpdateJobSchema,
  AssignJobSchema,
  ChangeJobStatusSchema,
  AddJobCommentSchema,
  UpdateJobCriteriaSchema,
} from "../schemas.js";
import { toCamelCase, handleError } from "../utils.js";
import { registerDomain } from "../lib/actions.js";

/**
 * Jobs are the assignment surface: a brief handed to one person, reviewed by
 * the owner. Two things make this domain different from every other one in
 * this server:
 *
 *   1. `jobs_guard()` is a TRIGGER, not an RLS policy. A request made with the
 *      secret key still runs it, and it decides permission by calling
 *      auth.uid() - which is NULL without a JWT. So reads run as the signed-in
 *      account and writes use `getActorClient()`, which is that same person, so
 *      the database applies the rules it applies to the dashboard.
 *   2. Assignment grants no permission. Handing someone a job they cannot
 *      read is the single most common way this goes wrong, so every assign
 *      result says so and points at the check to run.
 *
 * The six write verbs are one tool with an `action`, because choosing between
 * `create_job` and `update_job` and `assign_job` is a decision the model should
 * not have to make before it has a brief in hand.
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

function normalizeCriteria(input: unknown): Criteria[] {
  if (!Array.isArray(input)) return [];
  return input.map((item) => {
    if (typeof item === "string") return { id: randomUUID(), text: item, done: false };
    const row = item as { id?: string; text: string; done?: boolean };
    return { id: row.id ?? randomUUID(), text: row.text, done: Boolean(row.done) };
  });
}

async function roster(db: Awaited<ReturnType<typeof getDb>>): Promise<Member[]> {
  const { data, error } = await db.from("team_members").select("user_id,email,name");
  if (error) throw error;
  return ((data ?? []) as Member[]).filter((m) => m.user_id);
}

async function findMember(
  db: Awaited<ReturnType<typeof getDb>>,
  who: string
): Promise<Member | null> {
  const people = await roster(db);
  const needle = who.trim().toLowerCase();
  return (
    people.find((m) => (m.email ?? "").toLowerCase() === needle) ??
    people.find((m) => (m.name ?? "").toLowerCase() === needle) ??
    people.find((m) => (m.name ?? "").toLowerCase().includes(needle)) ??
    people.find((m) => (m.email ?? "").toLowerCase().includes(needle)) ??
    null
  );
}

/** Resolve "JB-0007" or a uuid to a row. */
async function loadJob(db: Awaited<ReturnType<typeof getDb>>, ref: string) {
  const isRef = /^jb[- ]?0*\d+$/i.test(ref.trim());
  const query = db.from("jobs").select("*");
  const { data, error } = isRef
    ? await query.eq("number_seq", Number(ref.replace(/\D/g, ""))).maybeSingle()
    : await query.eq("id", ref).maybeSingle();
  if (error) throw error;
  if (!data) throw new Error(`No job matches "${ref}" in this workspace.`);
  return data;
}

async function decorate(
  db: Awaited<ReturnType<typeof getDb>>,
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
  // ── the one write tool ────────────────────────────────────────────────────
  registerDomain(server, {
    name: "framestudio_job",
    title: "Job",
    description: `Work handed to a person: create a brief, edit it, hand it over, move it along, comment on it, tick criteria. The database decides what is legal - jobs_guard() owns the lifecycle, the column restrictions and who may review. Reading a brief and its thread is framestudio_get_job.`,
    actions: {
      create: {
        summary: "Write a brief and hand it to someone (draft until assigned)",
        schema: CreateJobSchema,
        run: async (params) => {
          const p = params as z.infer<typeof CreateJobSchema>;
          const reader = await getDb();
          const db = await getActorClient();

          let assigneeId: string | null = null;
          if (p.assignee) {
            const person = await findMember(reader, p.assignee);
            if (!person) {
              throw new Error(
                `No team member matches "${p.assignee}". Run framestudio_find type=team to see who exists.`
              );
            }
            assigneeId = person.user_id;
          }

          const row: Record<string, unknown> = {
            title: p.title,
            summary: p.summary ?? null,
            details: p.details ?? null,
            instructions: p.instructions ?? null,
            criteria: normalizeCriteria(p.criteria),
            priority: p.priority ?? "medium",
            due_date: p.dueDate ?? null,
            estimate_hours: p.estimateHours ?? null,
            assigned_to: assigneeId,
            client_id: p.clientId ?? null,
            status: p.status ?? (assigneeId ? "assigned" : "draft"),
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
        },
      },

      update: {
        summary: "Edit a brief's fields (bumps briefVersion once it was accepted)",
        schema: UpdateJobSchema,
        run: async (params) => {
          const p = params as z.infer<typeof UpdateJobSchema>;
          const reader = await getDb();
          const db = await getActorClient();
          const before = await loadJob(reader, p.job);

          const patch: Record<string, unknown> = {};
          if (p.title !== undefined) patch.title = p.title;
          if (p.summary !== undefined) patch.summary = p.summary;
          if (p.details !== undefined) patch.details = p.details;
          if (p.instructions !== undefined) patch.instructions = p.instructions;
          if (p.criteria !== undefined) patch.criteria = normalizeCriteria(p.criteria);
          if (p.priority !== undefined) patch.priority = p.priority;
          if (p.dueDate !== undefined) patch.due_date = p.dueDate;
          if (p.estimateHours !== undefined) patch.estimate_hours = p.estimateHours;
          if (p.clientId !== undefined) patch.client_id = p.clientId;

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
        },
      },

      assign: {
        summary: "Hand it to a person, or unassign with null (resets the stamps)",
        schema: AssignJobSchema,
        run: async (params) => {
          const p = params as z.infer<typeof AssignJobSchema>;
          const reader = await getDb();
          const db = await getActorClient();
          const before = await loadJob(reader, p.job);

          let assigneeId: string | null = null;
          let personName = "nobody";
          if (p.assignee) {
            const person = await findMember(reader, p.assignee);
            if (!person) throw new Error(`No team member matches "${p.assignee}".`);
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
                text: `${jobRef(before.number_seq as number)} is now with ${personName}.${reset}\n\nNo notification is sent. Confirm they can read it: framestudio_check_job_access with member="${p.assignee ?? ""}" job="${jobRef(before.number_seq as number)}".\n\n${JSON.stringify(job, null, 2)}`,
              },
            ],
          };
        },
      },

      status: {
        summary: "Move it along its lifecycle; only legal moves are accepted",
        schema: ChangeJobStatusSchema,
        run: async (params) => {
          const p = params as z.infer<typeof ChangeJobStatusSchema>;
          const reader = await getDb();
          const db = await getActorClient();
          const before = await loadJob(reader, p.job);

          const legal = REVIEW_MOVES[before.status] ?? [];
          if (!legal.includes(p.status)) {
            throw new Error(
              `${jobRef(before.number_seq as number)} is '${before.status}'; legal next statuses are: ${
                legal.length ? legal.join(", ") : "none"
              }.`
            );
          }

          const { data, error } = await db
            .from("jobs")
            .update({ status: p.status })
            .eq("id", before.id)
            .select()
            .single();
          if (error) throw error;

          if (p.note) {
            const { error: commentError } = await db.from("job_comments").insert({
              job_id: before.id,
              kind: "note",
              body: p.note,
            });
            if (commentError) {
              return {
                content: [
                  {
                    type: "text",
                    text: `Status changed to ${p.status}, but the note failed: ${commentError.message}`,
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
                text: `${jobRef(before.number_seq as number)}: ${before.status} -> ${p.status}.\n\n${JSON.stringify(job, null, 2)}`,
              },
            ],
          };
        },
      },

      comment: {
        summary: "Write to the thread: note, question or decision",
        schema: AddJobCommentSchema,
        run: async (params) => {
          const p = params as z.infer<typeof AddJobCommentSchema>;
          const reader = await getDb();
          const db = await getActorClient();
          const job = await loadJob(reader, p.job);

          const { data, error } = await db
            .from("job_comments")
            .insert({ job_id: job.id, kind: p.kind, body: p.body })
            .select()
            .single();
          if (error) throw error;

          return {
            content: [
              {
                type: "text",
                text: `Comment added to ${jobRef(job.number_seq as number)} as ${p.kind}.\n\n${JSON.stringify(toCamelCase(data), null, 2)}`,
              },
            ],
          };
        },
      },

      criteria: {
        summary: "Add, tick, untick or remove acceptance criteria (never bumps the version)",
        schema: UpdateJobCriteriaSchema,
        run: async (params) => {
          const p = params as z.infer<typeof UpdateJobCriteriaSchema>;
          const reader = await getDb();
          const db = await getActorClient();
          const job = await loadJob(reader, p.job);
          let criteria = normalizeCriteria(job.criteria);

          const locate = () =>
            criteria.findIndex((c) =>
              p.id ? c.id === p.id : c.text.toLowerCase() === (p.text ?? "").toLowerCase()
            );

          switch (p.operation) {
            case "add": {
              if (!p.text) throw new Error("operation=add needs text.");
              criteria.push({ id: randomUUID(), text: p.text, done: false });
              break;
            }
            case "tick":
            case "untick": {
              const index = locate();
              if (index < 0) throw new Error("No criterion matches that id or text.");
              criteria[index] = { ...criteria[index], done: p.operation === "tick" };
              break;
            }
            case "remove": {
              const index = locate();
              if (index < 0) throw new Error("No criterion matches that id or text.");
              criteria.splice(index, 1);
              break;
            }
            case "replace": {
              if (!p.items?.length) throw new Error("operation=replace needs items.");
              criteria = normalizeCriteria(p.items);
              break;
            }
            default:
              throw new Error(`Unknown criteria operation "${String(p.operation)}".`);
          }

          const { data, error } = await db
            .from("jobs")
            .update({ criteria })
            .eq("id", job.id)
            .select()
            .single();
          if (error) throw error;
          void data;

          const done = criteria.filter((c) => c.done).length;
          return {
            content: [
              {
                type: "text",
                text: `${jobRef(job.number_seq as number)} criteria: ${done}/${criteria.length} ticked.\n\n${JSON.stringify(criteria, null, 2)}`,
              },
            ],
          };
        },
      },
    },
  });

  // ── reading one brief is still its own tool ───────────────────────────────
  // A brief plus its thread plus the legal next moves is a shape `find`/`get`
  // do not produce, and it is the most-read thing in this domain.
  server.registerTool(
    "framestudio_get_job",
    {
      title: "Get Job",
      description: `One brief in full: summary, details, how-to instructions, criteria, thread comments, status, assignee, and which moves are legal next. Accepts a uuid or a JB-0007 reference.`,
      inputSchema: GetJobSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = await getDb();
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
}
