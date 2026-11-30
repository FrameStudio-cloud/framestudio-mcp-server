import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { describeError } from "./result.js";

/**
 * One tool per domain, many actions.
 *
 * The write surface had one tool per table-verb — `create_job`, `update_job`,
 * `assign_job`, `change_job_status`, `add_job_comment`, `update_job_criteria` —
 * six names to choose between before anything happens, each with its own schema
 * and its own paragraph of description. That is six descriptions the model pays
 * for on every turn and six chances to pick the wrong one.
 *
 * The shape is a FLAT object with an `action` enum, not a discriminated union.
 * A union validates nicely but the SDK converts it to an empty JSON Schema, so
 * the model would see a tool with no parameters at all — verified over a round
 * trip, not assumed. A flat schema keeps every field visible and documented,
 * and each action is re-validated against its own strict schema before it runs,
 * so "create needs a title" and "that field does not belong to this action" are
 * still refused with the field named.
 */

export type ActionResult = { content: { type: "text"; text: string }[] };

export type Action = {
  /** One line, shown in the tool description so a model can choose. */
  summary: string;
  /** The strict object the old per-verb tool accepted. */
  schema: z.ZodObject<z.ZodRawShape>;
  run: (params: Record<string, unknown>) => Promise<ActionResult>;
};

export type Domain = {
  name: string;
  title: string;
  /** Preamble: what this domain is for and the rules that bite. */
  description: string;
  actions: Record<string, Action>;
  readOnly?: boolean;
};

/** Every field any action accepts, all optional, so the schema stays visible. */
export function actionShape(domain: Domain): z.ZodRawShape {
  const shape: z.ZodRawShape = {
    action: z
      .enum(Object.keys(domain.actions) as [string, ...string[]])
      .describe(`What to do: ${Object.keys(domain.actions).join(" / ")}`),
  };
  for (const action of Object.values(domain.actions)) {
    for (const [key, field] of Object.entries(action.schema.shape)) {
      // Optional here even when one action requires it: the outer schema only
      // has to let the call through. Required-ness is decided per action below,
      // because a field create must supply is not one status must supply.
      if (!shape[key]) shape[key] = field.optional();
    }
  }
  return shape;
}

export function actionSchema(domain: Domain) {
  return z.object(actionShape(domain)).strict();
}

/** The action list, with what each one needs, so a model can choose. */
export function describeActions(domain: Domain): string {
  const lines = Object.entries(domain.actions).map(([name, action]) => {
    const shape = action.schema.shape;
    const required = Object.entries(shape)
      .filter(([, field]) => !field.isOptional())
      .map(([key]) => key);
    const optional = Object.keys(shape).filter((key) => !required.includes(key));
    const needs = required.length ? `needs ${required.join(", ")}` : "no required fields";
    return `- ${name}: ${action.summary} (${needs}${optional.length ? `; optional: ${optional.join(", ")}` : ""})`;
  });
  return `${domain.description}\n\nActions:\n${lines.join("\n")}`;
}

export function registerDomain(server: McpServer, domain: Domain) {
  server.registerTool(
    domain.name,
    {
      title: domain.title,
      description: describeActions(domain),
      inputSchema: actionSchema(domain),
      annotations: {
        readOnlyHint: Boolean(domain.readOnly),
        destructiveHint: Object.keys(domain.actions).some((a) => /delete|publish|cancel/.test(a)),
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (params: Record<string, unknown>) => {
      const { action, ...rest } = params as { action: string } & Record<string, unknown>;
      const chosen = domain.actions[action];
      if (!chosen) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Unknown action "${action}". Valid: ${Object.keys(domain.actions).join(", ")}.`,
            },
          ],
        };
      }

      // The flat schema lets every action's fields through; the action's own
      // strict schema is what decides whether this call is legal.
      const checked = chosen.schema.safeParse(rest);
      if (!checked.success) {
        const detail = checked.error.issues
          .map((issue) =>
            issue.code === "unrecognized_keys"
              ? `${issue.keys.join(", ")} does not belong to action "${action}"`
              : `${issue.path.join(".") || "input"}: ${issue.message}`
          )
          .join("; ");
        return {
          content: [{ type: "text" as const, text: `Error: ${action} — ${detail}` }],
        };
      }

      try {
        return await chosen.run(checked.data as Record<string, unknown>);
      } catch (error) {
        return { content: [{ type: "text" as const, text: `Error: ${describeError(error)}` }] };
      }
    }
  );
}

