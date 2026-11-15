import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { getMainClient } from "../supabase.js";
import {
  ListTeamSchema,
  ListRolesSchema,
  GrantCapabilitiesSchema,
  SetMemberRoleSchema,
  SetMemberStatusSchema,
  CheckJobAccessSchema,
} from "../schemas.js";
import { toCamelCase, handleError, AUTH_USER_ID } from "../utils.js";

/**
 * Team access: who exists, what they may do, and the one question that
 * actually matters when work is handed out - can this person read the job?
 *
 * Capabilities are computed the way `team_permissions()` computes them
 * (role caps, minus overrides.revoke, plus overrides.grant, and NOTHING while
 * must_change_password is set). That last clause is not a detail: it means an
 * invited teammate sees an empty app until they set their own password, and
 * a job handed to them is invisible.
 *
 * A role may be changed here, but nobody is ever created here: accounts are
 * issued by the app's invite endpoint, which is the only thing holding the
 * service-role key.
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
  // A temporary password must stay temporary: no capability at all until the
  // person sets their own. Mirrors team_permissions().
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

/**
 * Match a person by email or name: exact first, then partial, so "nathaniel"
 * finds "nathaniel kamau" without a uuid or a full address.
 */
function matchMember(
  members: Record<string, unknown>[],
  who: string
): Record<string, unknown> | undefined {
  const needle = who.trim().toLowerCase();
  const field = (m: Record<string, unknown>, key: string) =>
    String(m[key] ?? "").toLowerCase();
  return (
    members.find((m) => field(m, "email") === needle) ??
    members.find((m) => field(m, "name") === needle) ??
    members.find((m) => field(m, "name").includes(needle) || field(m, "email").includes(needle))
  );
}

export function registerTeamTools(server: McpServer) {
  server.registerTool(
    "framestudio_list_team",
    {
      title: "List Team",
      description: `Everyone in the workspace with their role, status, effective capabilities, and whether they can actually open assigned jobs. Use this before assigning work: it shows the two things that silently break a handoff - no jobs capability, or a temporary password that has not been replaced (which makes every capability read as empty).`,
      inputSchema: ListTeamSchema.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      try {
        const db = getMainClient();
        const { data: members, error } = await db
          .from("team_members")
          .select("id,user_id,email,name,status,role_id,overrides,must_change_password,last_seen_at,started_on")
          .eq("workspace_id", AUTH_USER_ID)
          .order("name", { ascending: true });
        if (error) throw error;

        const { data: roles, error: rolesError } = await db
          .from("roles")
          .select("id,name,permissions,is_system")
          .eq("workspace_id", AUTH_USER_ID);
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
      } catch (e) {
        return { content: [{ type: "text", text: handleError(e) }] };
      }
    }
  );

  server.registerTool(
    "framestudio_list_roles",
    {
      title: "List Roles",
      description: `The workspace's roles and the capabilities each one holds. Roles are the shared default; per-person overrides are set with framestudio_grant_capabilities.`,
      inputSchema: ListRolesSchema.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      try {
        const db = getMainClient();
        const { data, error } = await db
          .from("roles")
          .select("id,name,permissions,is_system")
          .eq("workspace_id", AUTH_USER_ID)
          .order("name", { ascending: true });
        if (error) throw error;
        return { content: [{ type: "text", text: JSON.stringify(toCamelCase(data), null, 2) }] };
      } catch (e) {
        return { content: [{ type: "text", text: handleError(e) }] };
      }
    }
  );

  server.registerTool(
    "framestudio_grant_capabilities",
    {
      title: "Grant Or Revoke Capabilities",
      description: `Set per-person capability overrides - the narrow way to unblock a handoff, e.g. grant ["jobs:assigned"] to one developer without widening the role for everyone. Pass only the lists you want to change; existing overrides are preserved. Revoking wins over the role.`,
      inputSchema: GrantCapabilitiesSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        const { data: members, error } = await db
          .from("team_members")
          .select("id,email,name,user_id,overrides,must_change_password,status,role_id")
          .eq("workspace_id", AUTH_USER_ID);
        if (error) throw error;

        const member = matchMember(
          (members ?? []) as Record<string, unknown>[],
          params.member
        );
        if (!member) throw new Error(`No team member matches "${params.member}".`);

        const current = (member.overrides as Overrides | null) ?? {};
        const grant = new Set(current.grant ?? []);
        const revoke = new Set(current.revoke ?? []);
        for (const cap of params.grant ?? []) {
          revoke.delete(cap);
          grant.add(cap);
        }
        for (const cap of params.revoke ?? []) {
          grant.delete(cap);
          revoke.add(cap);
        }

        const overrides = {
          grant: [...grant].sort(),
          revoke: [...revoke].sort(),
        };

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
        if ((params.grant ?? []).includes("jobs:assigned")) {
          lines.push("Verify with framestudio_check_job_access before telling anyone it is ready.");
        }

        return {
          content: [
            {
              type: "text",
              text: `${lines.join("\n")}\n\n${JSON.stringify({ overrides, effectiveCapabilities: caps }, null, 2)}`,
            },
          ],
        };
      } catch (e) {
        return { content: [{ type: "text", text: handleError(e) }] };
      }
    }
  );

  server.registerTool(
    "framestudio_set_member_role",
    {
      title: "Set Member Role",
      description: `Move someone to a different role. Per-person overrides survive the change, so revoke anything the old role granted and the new one would still carry.`,
      inputSchema: SetMemberRoleSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        const { data: roles, error: rolesError } = await db
          .from("roles")
          .select("id,name,permissions,is_system")
          .eq("workspace_id", AUTH_USER_ID);
        if (rolesError) throw rolesError;

        const role = ((roles ?? []) as Record<string, unknown>[]).find(
          (r) => String(r.name ?? "").toLowerCase() === params.role.trim().toLowerCase()
        );
        if (!role) {
          const available = ((roles ?? []) as Record<string, unknown>[])
            .map((r) => r.name)
            .join(", ");
          throw new Error(`No role named "${params.role}". Available: ${available}.`);
        }
        if (role.is_system && String(role.name).toLowerCase() === "owner") {
          throw new Error("The owner role is locked: it cannot be assigned to someone else.");
        }

        const { data: members, error } = await db
          .from("team_members")
          .select("id,email,name,overrides")
          .eq("workspace_id", AUTH_USER_ID);
        if (error) throw error;

        const member = matchMember(
          (members ?? []) as Record<string, unknown>[],
          params.member
        );
        if (!member) throw new Error(`No team member matches "${params.member}".`);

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
      } catch (e) {
        return { content: [{ type: "text", text: handleError(e) }] };
      }
    }
  );

  server.registerTool(
    "framestudio_set_member_status",
    {
      title: "Set Member Status",
      description: `Activate or suspend someone. Suspending denies every read and write instantly through RLS, without deleting their records - the safe offboarding step.`,
      inputSchema: SetMemberStatusSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();
        const { data: members, error } = await db
          .from("team_members")
          .select("id,email,name,status")
          .eq("workspace_id", AUTH_USER_ID);
        if (error) throw error;

        const member = matchMember(
          (members ?? []) as Record<string, unknown>[],
          params.member
        );
        if (!member) throw new Error(`No team member matches "${params.member}".`);

        const { error: updateError } = await db
          .from("team_members")
          .update({ status: params.status })
          .eq("id", member.id);
        if (updateError) throw updateError;

        return {
          content: [
            {
              type: "text",
              text: `${names(member)}: status ${member.status} -> ${params.status}.${
                params.status === "suspended"
                  ? " Every read and write is now denied at the database. Reassign their open work."
                  : ""
              }`,
            },
          ],
        };
      } catch (e) {
        return { content: [{ type: "text", text: handleError(e) }] };
      }
    }
  );

  server.registerTool(
    "framestudio_check_job_access",
    {
      title: "Check Job Access",
      description: `Answer the only question that matters before a handoff: can this person open this job? Emulates the job read policies from their effective capabilities. Treat "no" as truth and "yes" as very likely - confirm a yes by signing in as them, or with the SQL included in the result.`,
      inputSchema: CheckJobAccessSchema.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (params) => {
      try {
        const db = getMainClient();

        const { data: members, error } = await db
          .from("team_members")
          .select("id,email,name,user_id,status,role_id,overrides,must_change_password")
          .eq("workspace_id", AUTH_USER_ID);
        if (error) throw error;

        const member = matchMember(
          (members ?? []) as Record<string, unknown>[],
          params.member
        );
        if (!member) throw new Error(`No team member matches "${params.member}".`);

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

        const isRef = /^jb[- ]?0*\d+$/i.test(params.job.trim());
        const jobQuery = db.from("jobs").select("*").eq("workspace_id", AUTH_USER_ID);
        const { data: job, error: jobError } = isRef
          ? await jobQuery.eq("number_seq", Number(params.job.replace(/\D/g, ""))).maybeSingle()
          : await jobQuery.eq("id", params.job).maybeSingle();
        if (jobError) throw jobError;
        if (!job) throw new Error(`No job matches "${params.job}".`);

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
            reason =
              "They hold jobs:assigned, but this job belongs to someone else. Assignment is the gate.";
          } else {
            canRead = true;
            reason = "They hold jobs:assigned and this job is assigned to them.";
          }
        } else {
          reason =
            "They hold neither jobs:view nor jobs:assigned. Grant it with framestudio_grant_capabilities.";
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
      } catch (e) {
        return { content: [{ type: "text", text: handleError(e) }] };
      }
    }
  );
}
