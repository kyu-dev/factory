import { isAbsolute } from "node:path";
import { isMap, isScalar, LineCounter, parseDocument, type Document, type YAMLError } from "yaml";
import { z } from "zod";
import { HARNESS_NAMES } from "../harness/harness.ts";
import { formatDuration, parseDuration } from "../infra/duration.ts";
import {
  DEFAULT_AGENT_TIMEOUT_MS,
  DEFAULT_GATE_COMMAND_TIMEOUT_MS,
  DEFAULT_MAX_FAILURES,
  MAX_TIMEOUT_MS,
  RETRY,
  type AgentDefinition,
  type Factory,
  type FailurePolicy,
  type Step,
} from "./factory.ts";
import { isTemplateVariable, listPlaceholders, TEMPLATE_VARIABLES } from "./template.ts";

export interface ConfigIssue {
  path: string;
  line: number | null;
  column: number | null;
  message: string;
}

export type IssuePath = readonly (string | number)[];

export function formatIssue(issue: ConfigIssue): string {
  const location = issue.line === null ? "" : `line ${issue.line}:${issue.column} `;
  const path = issue.path === "" ? "" : `${issue.path}: `;
  return `${location}${path}${issue.message}`;
}

export interface FactoryParseResult {
  factory: Factory | null;
  errors: ConfigIssue[];
  warnings: ConfigIssue[];
  issueAt: (path: IssuePath, message: string) => ConfigIssue;
}

interface PendingIssue {
  path: IssuePath;
  key: string | null;
  message: string;
}

const AGENT_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;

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

const commandList = z.array(nonEmptyString, requiredWith("must be a list of shell commands"));

const projectSchema = z
  .string(requiredWith("must be the absolute path of the repository"))
  .refine(isAbsolute, { error: "must be an absolute path" });

const agentSchema = z.object({
  harness: z.enum(HARNESS_NAMES, requiredWith(`must be one of: ${HARNESS_NAMES.join(", ")}`)),
  prompt: nonEmptyString,
  verdict: z.boolean({ error: "must be true or false" }).default(false),
  model: nonEmptyString.optional(),
  args: z.array(z.string({ error: "must be a string" }), { error: "must be a list of strings" }).default([]),
});

const DURATION_HINT = "must be a duration such as 90s, 30m or 2h";

const durationSchema = z
  .string({ error: DURATION_HINT })
  .transform((text, context) => {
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

const agentStepSchema = z.object({ agent: nonEmptyString, ...stepFields });

const gateStepSchema = z.object({
  gate: commandList.min(1, { error: "must contain at least one command" }),
  ...stepFields,
});

type RawAgentStep = z.output<typeof agentStepSchema>;
type RawGateStep = z.output<typeof gateStepSchema>;
type RawStep = ({ kind: "agent" } & RawAgentStep) | ({ kind: "gate" } & RawGateStep);

const TOP_LEVEL_KEYS = ["project", "setup", "agents", "flow"];

class IssueCollector {
  readonly errors: PendingIssue[] = [];
  readonly warnings: PendingIssue[] = [];

  error(path: IssuePath, message: string, key: string | null = null): void {
    this.errors.push({ path, key, message });
  }

  warning(path: IssuePath, message: string, key: string | null = null): void {
    this.warnings.push({ path, key, message });
  }

  zodErrors(basePath: IssuePath, error: z.ZodError): void {
    for (const issue of error.issues) {
      const relative = issue.path.filter((segment) => typeof segment !== "symbol");
      this.error([...basePath, ...relative], issue.message);
    }
  }

  unknownKeys(value: Record<string, unknown>, allowed: readonly string[], path: IssuePath): void {
    for (const key of Object.keys(value)) {
      if (!allowed.includes(key)) {
        this.error(path, unknownKeyMessage(key, allowed), key);
      }
    }
  }
}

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

function sortByPosition(issues: ConfigIssue[]): ConfigIssue[] {
  const rank = (issue: ConfigIssue) => [issue.line ?? Number.MAX_SAFE_INTEGER, issue.column ?? 0] as const;
  return issues.toSorted((left, right) => {
    const [leftLine, leftColumn] = rank(left);
    const [rightLine, rightColumn] = rank(right);
    return leftLine - rightLine || leftColumn - rightColumn;
  });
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

interface ParsedAgents {
  valid: Map<string, AgentDefinition>;
  declared: ReadonlySet<string>;
}

function parseAgents(raw: unknown, issues: IssueCollector): ParsedAgents | null {
  if (!isRecord(raw)) {
    issues.error(["agents"], "must be a mapping of agent names to agent definitions");
    return null;
  }
  const agents = new Map<string, AgentDefinition>();
  const allowedKeys = Object.keys(agentSchema.shape);

  for (const [name, value] of Object.entries(raw)) {
    const path = ["agents", name];
    if (!AGENT_NAME_PATTERN.test(name)) {
      issues.error(["agents"], `invalid agent name "${name}": use lowercase letters, digits, "-" and "_"`, name);
      continue;
    }
    if (name === RETRY) {
      issues.error(["agents"], `"${RETRY}" is reserved for on_fail and cannot name an agent`, name);
      continue;
    }
    if (!isRecord(value)) {
      issues.error(path, "must be a mapping with `harness` and `prompt`");
      continue;
    }
    issues.unknownKeys(value, allowedKeys, path);
    const definition = parseSection(agentSchema, value, path, issues);
    if (definition === null) {
      continue;
    }
    for (const placeholder of listPlaceholders(definition.prompt)) {
      if (!isTemplateVariable(placeholder)) {
        issues.error(
          [...path, "prompt"],
          `unknown placeholder {{${placeholder}}}; available: ${TEMPLATE_VARIABLES.map((v) => `{{${v}}}`).join(", ")}`,
        );
      }
    }
    agents.set(name, {
      name,
      harness: definition.harness,
      prompt: definition.prompt,
      verdict: definition.verdict,
      model: definition.model ?? null,
      args: definition.args,
    });
  }
  const declared = Object.keys(raw).filter((name) => AGENT_NAME_PATTERN.test(name) && name !== RETRY);
  return { valid: agents, declared: new Set(declared) };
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

function resolveFlow(rawSteps: readonly (RawStep | null)[], agents: ParsedAgents, issues: IssueCollector): Step[] | null {
  const ids = assignStepIds(rawSteps);
  const steps: Step[] = [];
  let complete = true;

  rawSteps.forEach((raw, index) => {
    if (raw === null) {
      complete = false;
      return;
    }
    const path = ["flow", index];
    const id = ids[index]!;
    const onFail = resolveFailurePolicy(raw, index, rawSteps, agents, issues);

    if (raw.kind === "gate") {
      if (onFail !== undefined) {
        const timeoutMs = raw.timeout ?? DEFAULT_GATE_COMMAND_TIMEOUT_MS;
        steps.push({ kind: "gate", index, id, commands: raw.gate, onFail, timeoutMs });
      } else {
        complete = false;
      }
      return;
    }

    const agent = agents.valid.get(raw.agent);
    if (agent === undefined) {
      if (!agents.declared.has(raw.agent)) {
        issues.error([...path, "agent"], unknownAgentMessage(raw.agent, agents.declared));
      }
      complete = false;
      return;
    }
    if (onFail === undefined) {
      complete = false;
      return;
    }
    if (onFail?.kind === "goto" && !agent.verdict) {
      issues.error(
        [...path, "on_fail"],
        `agent "${agent.name}" has no verdict, so this step only fails on harness errors, which are never sent to another agent: use on_fail: ${RETRY}`,
      );
      complete = false;
      return;
    }
    steps.push({ kind: "agent", index, id, agent, onFail, timeoutMs: raw.timeout ?? DEFAULT_AGENT_TIMEOUT_MS });
  });

  return complete ? steps : null;
}

function resolveFailurePolicy(
  raw: RawStep,
  index: number,
  rawSteps: readonly (RawStep | null)[],
  agents: ParsedAgents,
  issues: IssueCollector,
): FailurePolicy | null | undefined {
  const path = ["flow", index];
  if (raw.on_fail === undefined) {
    if (raw.max !== undefined) {
      issues.error([...path, "max"], "has no effect without on_fail");
      return undefined;
    }
    return null;
  }

  const max = raw.max ?? DEFAULT_MAX_FAILURES;
  if (raw.on_fail === RETRY) {
    return { kind: "retry", max };
  }

  if (!agents.declared.has(raw.on_fail)) {
    issues.error(
      [...path, "on_fail"],
      `must be "${RETRY}" or the name of an agent; ${unknownAgentMessage(raw.on_fail, agents.declared)}`,
    );
    return undefined;
  }

  const targetIndex = findLastIndex(
    rawSteps,
    (candidate, candidateIndex) =>
      candidateIndex <= index && candidate?.kind === "agent" && candidate.agent === raw.on_fail,
  );
  if (targetIndex === -1) {
    issues.error(
      [...path, "on_fail"],
      `agent "${raw.on_fail}" does not run at or before this step: on_fail can only send work back to an earlier agent`,
    );
    return undefined;
  }
  if (targetIndex === index) {
    return { kind: "retry", max };
  }
  return { kind: "goto", agent: raw.on_fail, stepIndex: targetIndex, max };
}

function assignStepIds(rawSteps: readonly (RawStep | null)[]): string[] {
  const used = new Set<string>();
  return rawSteps.map((raw, index) => {
    const base = raw === null ? `step-${index + 1}` : raw.kind === "agent" ? raw.agent : "gate";
    let id = base;
    for (let suffix = 2; used.has(id); suffix += 1) {
      id = `${base}-${suffix}`;
    }
    used.add(id);
    return id;
  });
}

function reportWarnings(
  agents: ReadonlyMap<string, AgentDefinition>,
  flow: readonly Step[] | null,
  issues: IssueCollector,
): void {
  if (flow === null) {
    return;
  }
  const usedAgents = new Set(flow.flatMap((step) => (step.kind === "agent" ? [step.agent.name] : [])));
  for (const name of agents.keys()) {
    if (!usedAgents.has(name)) {
      issues.warning(["agents", name], "is never used in the flow");
    }
  }

  const lastGate = findLastIndex(flow, (step) => step.kind === "gate");
  if (lastGate === -1) {
    issues.warning(["flow"], "has no gate: the factory commits only when a gate passes, so nothing will be committed");
    return;
  }
  for (const step of flow.slice(lastGate + 1)) {
    if (step.kind === "agent" && !step.agent.verdict) {
      issues.warning(
        ["flow", step.index],
        `changes made by agent "${step.agent.name}" after the last gate are never committed`,
      );
    }
  }
}

function unknownAgentMessage(name: string, declared: ReadonlySet<string>): string {
  const names = [...declared];
  if (names.length === 0) {
    return `unknown agent "${name}": no agents are defined`;
  }
  const suggestion = closestMatch(name, names);
  const hint = suggestion === null ? "" : ` (did you mean "${suggestion}"?)`;
  return `unknown agent "${name}"${hint}; defined agents: ${names.join(", ")}`;
}

function unknownKeyMessage(key: string, allowed: readonly string[]): string {
  const suggestion = closestMatch(key, allowed);
  const hint = suggestion === null ? "" : ` (did you mean "${suggestion}"?)`;
  return `unknown key "${key}"${hint}; allowed keys: ${allowed.join(", ")}`;
}

function closestMatch(input: string, candidates: readonly string[]): string | null {
  let best: string | null = null;
  let bestDistance = Math.max(2, Math.floor(input.length / 3)) + 1;
  for (const candidate of candidates) {
    const distance = editDistance(input.toLowerCase(), candidate.toLowerCase());
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return best;
}

function editDistance(left: string, right: string): number {
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= right.length; j += 1) {
      const substitution = previous[j - 1]! + (left[i - 1] === right[j - 1] ? 0 : 1);
      current.push(Math.min(previous[j]! + 1, current[j - 1]! + 1, substitution));
    }
    previous = current;
  }
  return previous[right.length]!;
}

function findLastIndex<T>(items: readonly T[], predicate: (item: T, index: number) => boolean): number {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    if (predicate(items[index]!, index)) {
      return index;
    }
  }
  return -1;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function yamlErrorToIssue(error: YAMLError, lineCounter: LineCounter): ConfigIssue {
  const position = lineCounter.linePos(error.pos[0]);
  return { path: "", line: position.line, column: position.col, message: error.message };
}

function locateIssue(issue: PendingIssue, document: Document, lineCounter: LineCounter): ConfigIssue {
  const offset = findOffset(issue, document);
  const position = offset === null ? null : lineCounter.linePos(offset);
  const path = issue.key === null ? issue.path : [...issue.path, issue.key];
  return {
    path: formatPath(path),
    line: position?.line ?? null,
    column: position?.col ?? null,
    message: issue.message,
  };
}

function findOffset(issue: PendingIssue, document: Document): number | null {
  const node = issue.path.length === 0 ? document.contents : document.getIn(issue.path, true);
  if (issue.key !== null && isMap(node)) {
    const pair = node.items.find((item) => isScalar(item.key) && item.key.value === issue.key);
    if (pair !== undefined && isScalar(pair.key) && pair.key.range) {
      return pair.key.range[0];
    }
  }
  if (node !== null && typeof node === "object" && "range" in node && Array.isArray(node.range)) {
    return node.range[0] as number;
  }
  if (issue.path.length > 0) {
    return findOffset({ path: issue.path.slice(0, -1), key: null, message: issue.message }, document);
  }
  return null;
}

function formatPath(path: IssuePath): string {
  return path.reduce<string>((formatted, segment) => {
    if (typeof segment === "number") {
      return `${formatted}[${segment}]`;
    }
    return formatted === "" ? segment : `${formatted}.${segment}`;
  }, "");
}
