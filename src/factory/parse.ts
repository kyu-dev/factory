import { LineCounter, parseDocument } from "yaml";
import { z } from "zod";
import { RETRY, type AgentDefinition, type Factory } from "./factory.ts";
import { reportWarnings, resolveFlow, type ParsedAgents } from "./flow.ts";
import {
  IssueCollector,
  locateIssue,
  sortByPosition,
  yamlErrorToIssue,
  type ConfigIssue,
  type IssuePath,
  type PendingIssue,
} from "./issues.ts";
import {
  TOP_LEVEL_KEYS,
  agentSchema,
  agentStepSchema,
  commandList,
  gateStepSchema,
  projectSchema,
  type RawStep,
} from "./schema.ts";
import { isTemplateVariable, listPlaceholders, TEMPLATE_VARIABLES } from "./template.ts";

export interface FactoryParseResult {
  factory: Factory | null;
  errors: ConfigIssue[];
  warnings: ConfigIssue[];
  issueAt: (path: IssuePath, message: string) => ConfigIssue;
}

const AGENT_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;

export function parseFactory(source: string): FactoryParseResult {
  const lineCounter = new LineCounter();
  const document = parseDocument(source, { lineCounter, prettyErrors: false, uniqueKeys: true });
  const locate = (issue: PendingIssue) => locateIssue(issue, document, lineCounter);
  const issueAt = (path: IssuePath, message: string) => locate({ path, key: null, message });

  if (document.errors.length > 0) {
    return {
      factory: null,
      errors: document.errors.map((error) => yamlErrorToIssue(error, lineCounter)),
      warnings: [],
      issueAt,
    };
  }

  const issues = new IssueCollector();
  const factory = buildFactory(document.toJS(), issues);
  return {
    factory: issues.errors.length === 0 ? factory : null,
    errors: sortByPosition(issues.errors.map(locate)),
    warnings: sortByPosition(issues.warnings.map(locate)),
    issueAt,
  };
}

function buildFactory(raw: unknown, issues: IssueCollector): Factory | null {
  if (!isRecord(raw)) {
    issues.error([], "factory.yaml must be a mapping with `project`, `agents` and `flow`");
    return null;
  }
  issues.unknownKeys(raw, TOP_LEVEL_KEYS, []);

  const project = parseSection(projectSchema, raw["project"], ["project"], issues);
  const setup = parseSection(commandList, raw["setup"] ?? [], ["setup"], issues);
  const agents = parseAgents(raw["agents"] ?? {}, issues);
  const rawSteps = parseRawSteps(raw["flow"], issues);
  if (agents === null || rawSteps === null) {
    return null;
  }
  const flow = resolveFlow(rawSteps, agents, issues);
  reportWarnings(agents.valid, flow, issues);
  if (project === null || setup === null || flow === null) {
    return null;
  }
  return { project, setup, agents: agents.valid, flow };
}

function parseSection<Schema extends z.ZodType>(
  schema: Schema,
  value: unknown,
  path: IssuePath,
  issues: IssueCollector,
): z.output<Schema> | null {
  const result = schema.safeParse(value);
  if (!result.success) {
    issues.zodErrors(path, result.error);
    return null;
  }
  return result.data;
}

function parseAgents(raw: unknown, issues: IssueCollector): ParsedAgents | null {
  if (!isRecord(raw)) {
    issues.error(["agents"], "must be a mapping of agent names to agent definitions");
    return null;
  }
  const agents = new Map<string, AgentDefinition>();
  for (const [name, value] of Object.entries(raw)) {
    const definition = parseAgent(name, value, issues);
    if (definition !== null) {
      agents.set(name, definition);
    }
  }
  const declared = Object.keys(raw).filter((name) => AGENT_NAME_PATTERN.test(name) && name !== RETRY);
  return { valid: agents, declared: new Set(declared) };
}

function parseAgent(name: string, value: unknown, issues: IssueCollector): AgentDefinition | null {
  const path = ["agents", name];
  if (!AGENT_NAME_PATTERN.test(name)) {
    issues.error(["agents"], `invalid agent name "${name}": use lowercase letters, digits, "-" and "_"`, name);
    return null;
  }
  if (name === RETRY) {
    issues.error(["agents"], `"${RETRY}" is reserved for on_fail and cannot name an agent`, name);
    return null;
  }
  if (!isRecord(value)) {
    issues.error(path, "must be a mapping with `harness` and `prompt`");
    return null;
  }
  issues.unknownKeys(value, Object.keys(agentSchema.shape), path);
  const definition = parseSection(agentSchema, value, path, issues);
  if (definition === null) {
    return null;
  }
  rejectUnknownPlaceholders(definition.prompt, path, issues);
  return {
    name,
    harness: definition.harness,
    prompt: definition.prompt,
    verdict: definition.verdict,
    model: definition.model ?? null,
    args: definition.args,
  };
}

function rejectUnknownPlaceholders(prompt: string, path: IssuePath, issues: IssueCollector): void {
  for (const placeholder of listPlaceholders(prompt)) {
    if (!isTemplateVariable(placeholder)) {
      issues.error(
        [...path, "prompt"],
        `unknown placeholder {{${placeholder}}}; available: ${TEMPLATE_VARIABLES.map((v) => `{{${v}}}`).join(", ")}`,
      );
    }
  }
}

function parseRawSteps(raw: unknown, issues: IssueCollector): (RawStep | null)[] | null {
  if (raw === undefined) {
    issues.error(["flow"], "is required");
    return null;
  }
  if (!Array.isArray(raw)) {
    issues.error(["flow"], "must be a list of steps");
    return null;
  }
  if (raw.length === 0) {
    issues.error(["flow"], "must contain at least one step");
    return null;
  }
  return raw.map((value, index) => parseRawStep(value, ["flow", index], issues));
}

function parseRawStep(raw: unknown, path: IssuePath, issues: IssueCollector): RawStep | null {
  if (!isRecord(raw)) {
    issues.error(path, "must be a mapping with either `agent` or `gate`");
    return null;
  }
  const hasAgent = "agent" in raw;
  const hasGate = "gate" in raw;
  if (hasAgent && hasGate) {
    issues.error(path, "must define either `agent` or `gate`, not both");
    return null;
  }
  if (!hasAgent && !hasGate) {
    issues.error(path, "must define either `agent` or `gate`");
    return null;
  }
  if (hasAgent) {
    issues.unknownKeys(raw, Object.keys(agentStepSchema.shape), path);
    const step = parseSection(agentStepSchema, raw, path, issues);
    return step === null ? null : { kind: "agent", ...step };
  }
  issues.unknownKeys(raw, Object.keys(gateStepSchema.shape), path);
  const step = parseSection(gateStepSchema, raw, path, issues);
  return step === null ? null : { kind: "gate", ...step };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
