import { isAbsolute } from "node:path";
import { z } from "zod";
import { HARNESS_NAMES } from "../harness/harness.ts";
import { formatDuration, parseDuration } from "../infra/duration.ts";
import { MAX_TIMEOUT_MS } from "./factory.ts";

function requiredWith(message: string) {
  return { error: (issue: { input?: unknown }) => (issue.input === undefined ? "is required" : message) };
}

function stringExpected(issue: { input?: unknown }): string {
  const { input } = issue;
  if (input === undefined) {
    return "is required";
  }
  if (typeof input === "boolean" || typeof input === "number") {
    return `must be a string: YAML read ${String(input)} as a ${typeof input}, quote it to keep it as text`;
  }
  return "must be a string";
}

const nonEmptyString = z.string({ error: stringExpected }).trim().min(1, { error: "must not be empty" });

export const commandList = z.array(nonEmptyString, requiredWith("must be a list of shell commands"));

export const projectSchema = z
  .string(requiredWith("must be the absolute path of the repository"))
  .refine(isAbsolute, { error: "must be an absolute path" });

export const agentSchema = z.object({
  harness: z.enum(HARNESS_NAMES, requiredWith(`must be one of: ${HARNESS_NAMES.join(", ")}`)),
  prompt: nonEmptyString,
  verdict: z.boolean({ error: "must be true or false" }).default(false),
  model: nonEmptyString.optional(),
  args: z.array(z.string({ error: "must be a string" }), { error: "must be a list of strings" }).default([]),
});

const DURATION_HINT = "must be a duration such as 90s, 30m or 2h";

const durationSchema = z.string({ error: DURATION_HINT }).transform((text, context) => {
  const ms = parseDuration(text);
  if (ms === null || ms === 0) {
    context.addIssue({ code: "custom", message: DURATION_HINT });
    return z.NEVER;
  }
  if (ms > MAX_TIMEOUT_MS) {
    context.addIssue({ code: "custom", message: `must be at most ${formatDuration(MAX_TIMEOUT_MS)}` });
    return z.NEVER;
  }
  return ms;
});

const stepFields = {
  on_fail: nonEmptyString.optional(),
  max: z.int({ error: "must be a positive integer" }).positive({ error: "must be a positive integer" }).optional(),
  timeout: durationSchema.optional(),
};

export const agentStepSchema = z.object({ agent: nonEmptyString, ...stepFields });

export const gateStepSchema = z.object({
  gate: commandList.min(1, { error: "must contain at least one command" }),
  ...stepFields,
});

export type RawAgentStep = z.output<typeof agentStepSchema>;
export type RawGateStep = z.output<typeof gateStepSchema>;
export type RawStep = ({ kind: "agent" } & RawAgentStep) | ({ kind: "gate" } & RawGateStep);

export const TOP_LEVEL_KEYS = ["project", "setup", "agents", "flow"];
