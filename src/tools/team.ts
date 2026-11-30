import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { z } from "zod";
import { getDb } from "../supabase.js";
import {
  ListTeamSchema,
  ListRolesSchema,
  GrantCapabilitiesSchema,
  SetMemberRoleSchema,
  SetMemberStatusSchema,
  CheckJobAccessSchema,
} from "../schemas.js";
import { toCamelCase } from "../utils.js";
import { registerDomain } from "../lib/actions.js";

/**
 * Team access: who exists, what they may do, and the one question that actually
 * matters when work is handed out - can this person read the job?
 *
 * Capabilities are computed the way `team_permissions()` computes them (role
 * caps, minus overrides.revoke, plus overrides.grant, and NOTHING while
 * must_change_password is set). That last clause is not a detail: an invited
 * teammate sees an empty app until they set their own password, and a job
 * handed to them is invisible.
 *
 * This is a deliberate second implementation of `team_permissions()`, kept
 * because the answer has to be available *before* a handoff and RLS cannot be
 * asked "what would they see". `check_job_access` prints the SQL to confirm it
 * for real, and Phase 4 should replace the arithmetic with `get_my_access()`
 * run as them.
 *
 * Nobody is ever created here: accounts are issued by the app's invite
 * endpoint, the only thing holding the service-role key.
 */

type Overrides = { grant?: string[]; revoke?: string[] };

function hasCap(caps: string[], cap: string): boolean {
  if (caps.includes("*")) return true;
  if (caps.includes(cap)) return true;
  const [thing] = cap.split(":");
  return caps.includes(`${thing}:*`);
}

function effectiveCaps(
  rolePermissions: string[] | null | undefined,
  overrides: Overrides | null | undefined,
  mustChangePassword: boolean
): string[] {
  if (mustChangePassword) return [];
  const caps = new Set(rolePermissions ?? []);
  for (const cap of overrides?.revoke ?? []) caps.delete(cap);
  for (const cap of overrides?.grant ?? []) caps.add(cap);
  return [...caps].sort();
}

function names(member: Record<string, unknown> | null | undefined): string {
  if (!member) return "unknown";
  return (member.name as string) || (member.email as string) || "unknown";
}

function jobRef(numberSeq: unknown): string {
  return `JB-${String(Number(numberSeq ?? 0)).padStart(4, "0")}`;
}

/** Exact email/name first, then partial, so "nathaniel" finds "nathaniel kamau". */
function matchMember(
  members: Record<string, unknown>[],
  who: string
): Record<string, unknown> | undefined {
  const needle = who.trim().toLowerCase();
  const field = (m: Record<string, unknown>, key: string) => String(m[key] ?? "").toLowerCase();
  return (
    members.find((m) => field(m, "email") === needle) ??
    members.find((m) => field(m, "name") === needle) ??
    members.find((m) => field(m, "name").includes(needle) || field(m, "email").includes(needle))
  );
}

export function registerTeamTools(server: McpServer) {
  registerDomain(server, {
    name: "framestudio_team",
    title: "Team",
    description: `Who is in the workspace, what they are allowed to do, and whether they can actually open a brief. Capability strings are "<thing>:<verb>" with * and <thing>:* wildcards. Two states silently zero every capability: a temporary password that was never replaced, and a status that is not active - both are reported, because a grant that looks applied but is inert is worse than a refusal.`,
    actions: {
      list: {
        summary: "Everyone, their role, status, effective capabilities and blockers",
        schema: ListTeamSchema,
        run: async () => {
          const db = await getDb();
          const { data: members, error } = await db
            .from("team_members")
            .select("id,user_id,email,name,status,role_id,overrides,must_change_password,last_seen_at,started_on")
            .order("name", { ascending: true });
          if (error) throw error;

          const { data: roles, error: rolesError } = await db
            .from("roles")
            .select("id,name,permissions,is_system");
          if (rolesError) throw rolesError;

          const roleById = new Map(
            ((roles ?? []) as Record<string, unknown>[]).map((r) => [r.id as string, r])
          );

          const rows = ((members ?? []) as Record<string, unknown>[]).map((m) => {
            const role = roleById.get(m.role_id as string);
            const mustChange = Boolean(m.must_change_password);
            const caps = effectiveCaps(
              (role?.permissions as string[] | undefined) ?? [],
              (m.overrides as Overrides | undefined) ?? {},
              mustChange
            );
            return {
              name: m.name,
              email: m.email,
              role: role?.name ?? null,
              status: m.status,
              userId: m.user_id,
              mustChangePassword: mustChange,
              overrides: m.overrides ?? {},
              capabilityCount: caps.length,
              canViewAllJobs: hasCap(caps, "jobs:view"),
              canReadAssignedJobs: hasCap(caps, "jobs:assigned"),
              canWriteJobs: hasCap(caps, "jobs:update"),
              canReviewJobs: hasCap(caps, "jobs:review"),
              lastSeenAt: m.last_seen_at,
              blockedReason: mustChange
                ? "Temporary password not replaced: every capability is empty and RLS refuses every read. They must sign in and set their own password."
                : m.status !== "active"
                  ? `Status is '${m.status}': RLS denies everything until it is active again.`
                  : null,
            };
          });

          return { content: [{ type: "text", text: JSON.stringify(rows, null, 2) }] };
        },
      },

      roles: {
        summary: "The workspace's roles and the capabilities each holds",
        schema: ListRolesSchema,
        run: async () => {
          const db = await getDb();
          const { data, error } = await db
            .from("roles")
            .select("id,name,permissions,is_system")
            .order("name", { ascending: true });
          if (error) throw error;
          return { content: [{ type: "text", text: JSON.stringify(toCamelCase(data), null, 2) }] };
        },
      },

      grant: {
        summary: "Set per-person capability overrides (the narrow way to unblock a handoff)",
        schema: GrantCapabilitiesSchema,
        run: async (params) => {
          const p = params as z.infer<typeof GrantCapabilitiesSchema>;
          const db = await getDb();
          const { data: members, error } = await db
            .from("team_members")
            .select("id,email,name,user_id,overrides,must_change_password,status,role_id");
          if (error) throw error;

          const member = matchMember((members ?? []) as Record<string, unknown>[], p.member);
          if (!member) throw new Error(`No team member matches "${p.member}".`);

          const current = (member.overrides as Overrides | null) ?? {};
          const grant = new Set(current.grant ?? []);
          const revoke = new Set(current.revoke ?? []);
          for (const cap of p.grant ?? []) {
            revoke.delete(cap);
            grant.add(cap);
          }
          for (const cap of p.revoke ?? []) {
            grant.delete(cap);
            revoke.add(cap);
          }

          const overrides = { grant: [...grant].sort(), revoke: [...revoke].sort() };

          const { error: updateError } = await db
            .from("team_members")
            .update({ overrides })
            .eq("id", member.id);
          if (updateError) throw updateError;

          const { data: roleRow } = await db
            .from("roles")
            .select("permissions,name")
            .eq("id", member.role_id)
            .maybeSingle();

          const mustChange = Boolean(member.must_change_password);
          const caps = effectiveCaps(
            (roleRow?.permissions as string[] | undefined) ?? [],
            overrides,
            mustChange
          );

          const lines = [
            `${names(member)}: overrides saved.`,
            `Role ${roleRow?.name ?? "(none)"}, effective capabilities: ${caps.length}.`,
          ];
          if (mustChange) {
            lines.push(
              "BUT they still hold a temporary password, so team_permissions() returns {} and this grant is inert. They must sign in and set their own password first."
            );
          }
          if (member.status !== "active") {
            lines.push(`Status is '${member.status}'; RLS denies everything until it is active.`);
          }
          if ((p.grant ?? []).includes("jobs:assigned")) {
            lines.push("Verify with action check_job_access before telling anyone it is ready.");
          }

          return {
            content: [
              {
                type: "text",
                text: `${lines.join("\n")}\n\n${JSON.stringify({ overrides, effectiveCapabilities: caps }, null, 2)}`,
              },
            ],
          };
        },
      },

      set_role: {
        summary: "Move someone to another role (their overrides survive)",
        schema: SetMemberRoleSchema,
        run: async (params) => {
          const p = params as z.infer<typeof SetMemberRoleSchema>;
          const db = await getDb();
          const { data: roles, error: rolesError } = await db
            .from("roles")
            .select("id,name,permissions,is_system");
          if (rolesError) throw rolesError;

          const role = ((roles ?? []) as Record<string, unknown>[]).find(
            (r) => String(r.name ?? "").toLowerCase() === p.role.trim().toLowerCase()
          );
          if (!role) {
            const available = ((roles ?? []) as Record<string, unknown>[]).map((r) => r.name).join(", ");
            throw new Error(`No role named "${p.role}". Available: ${available}.`);
          }
          if (role.is_system && String(role.name).toLowerCase() === "owner") {
            throw new Error("The owner role is locked: it cannot be assigned to someone else.");
          }

          const { data: members, error } = await db
            .from("team_members")
            .select("id,email,name,overrides");
          if (error) throw error;

          const member = matchMember((members ?? []) as Record<string, unknown>[], p.member);
          if (!member) throw new Error(`No team member matches "${p.member}".`);

          const { error: updateError } = await db
            .from("team_members")
            .update({ role_id: role.id })
            .eq("id", member.id);
          if (updateError) throw updateError;

          const overrides = (member.overrides as Overrides | null) ?? {};
          const revoked = overrides.revoke ?? [];
          const warning = revoked.length
            ? `\nNote: this person has overrides.revoke = ${JSON.stringify(revoked)}. Those stay revoked even if the new role grants them.`
            : "";

          return {
            content: [
              {
                type: "text",
                text: `${names(member)} is now ${role.name} (${((role.permissions as string[]) ?? []).length} capabilities).${warning}`,
              },
            ],
          };
        },
      },

      set_status: {
        summary: "Activate or suspend someone (suspending denies everything instantly)",
        schema: SetMemberStatusSchema,
        run: async (params) => {
          const p = params as z.infer<typeof SetMemberStatusSchema>;
          const db = await getDb();
          const { data: members, error } = await db
            .from("team_members")
            .select("id,email,name,status");
          if (error) throw error;

          const member = matchMember((members ?? []) as Record<string, unknown>[], p.member);
          if (!member) throw new Error(`No team member matches "${p.member}".`);

          const { error: updateError } = await db
            .from("team_members")
            .update({ status: p.status })
            .eq("id", member.id);
          if (updateError) throw updateError;

          return {
            content: [
              {
                type: "text",
                text: `${names(member)}: status ${member.status} -> ${p.status}.${
                  p.status === "suspended"
                    ? " Every read and write is now denied at the database. Reassign their open work."
                    : ""
                }`,
              },
            ],
          };
        },
      },

      check_job_access: {
        summary: "Can this person open this brief? (answers before a handoff)",
        schema: CheckJobAccessSchema,
        run: async (params) => {
          const p = params as z.infer<typeof CheckJobAccessSchema>;
          const db = await getDb();

          const { data: members, error } = await db
            .from("team_members")
            .select("id,email,name,user_id,status,role_id,overrides,must_change_password");
          if (error) throw error;

          const member = matchMember((members ?? []) as Record<string, unknown>[], p.member);
          if (!member) throw new Error(`No team member matches "${p.member}".`);

          const { data: roleRow } = await db
            .from("roles")
            .select("permissions,name")
            .eq("id", member.role_id)
            .maybeSingle();

          const mustChange = Boolean(member.must_change_password);
          const caps = effectiveCaps(
            (roleRow?.permissions as string[] | undefined) ?? [],
            (member.overrides as Overrides | null) ?? {},
            mustChange
          );

          const isRef = /^jb[- ]?0*\d+$/i.test(p.job.trim());
          const jobQuery = db.from("jobs").select("*");
          const { data: job, error: jobError } = isRef
            ? await jobQuery.eq("number_seq", Number(p.job.replace(/\D/g, ""))).maybeSingle()
            : await jobQuery.eq("id", p.job).maybeSingle();
          if (jobError) throw jobError;
          if (!job) throw new Error(`No job matches "${p.job}".`);

          let canRead = false;
          let reason = "";

          if (mustChange) {
            reason =
              "They still hold a temporary password, so team_permissions() returns {} and every read is refused.";
          } else if (member.status !== "active") {
            reason = `Their status is '${member.status}': RLS denies everything until it is active.`;
          } else if (hasCap(caps, "jobs:view")) {
            canRead = true;
            reason = "They hold jobs:view, which sees every job in the workspace.";
          } else if (hasCap(caps, "jobs:assigned")) {
            if (job.status === "draft") {
              reason =
                "They hold jobs:assigned, but drafts are excluded from that read path; only jobs:view sees a draft.";
            } else if (job.assigned_to !== member.user_id) {
              reason = "They hold jobs:assigned, but this job belongs to someone else. Assignment is the gate.";
            } else {
              canRead = true;
              reason = "They hold jobs:assigned and this job is assigned to them.";
            }
          } else {
            reason = "They hold neither jobs:view nor jobs:assigned. Grant it with action grant.";
          }

          const userId = member.user_id ?? "<their-user-id>";
          const result = {
            member: names(member),
            role: roleRow?.name ?? null,
            job: jobRef(job.number_seq),
            status: job.status,
            assignee: job.assigned_to ?? null,
            canRead,
            reason,
            verifyWith: canRead
              ? `-- confirm rather than trust: run as them, then roll back\nbegin;\nselect set_config('request.jwt.claims', json_build_object('sub','${userId}','role','authenticated')::text, true);\nset local role authenticated;\nselect id, title from public.jobs where id = '${job.id}';\nrollback;`
              : null,
          };

          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        },
      },
    },
  });
}
