import {
  DEFAULT_AGENT_TIMEOUT_MS,
  DEFAULT_GATE_COMMAND_TIMEOUT_MS,
  DEFAULT_MAX_FAILURES,
  RETRY,
  type AgentDefinition,
  type FailurePolicy,
  type Step,
} from "./factory.ts";
import { unknownAgentMessage, type IssueCollector } from "./issues.ts";
import type { RawAgentStep, RawStep } from "./schema.ts";

export interface ParsedAgents {
  valid: Map<string, AgentDefinition>;
  declared: ReadonlySet<string>;
}

export function resolveFlow(
  rawSteps: readonly (RawStep | null)[],
  agents: ParsedAgents,
  issues: IssueCollector,
): Step[] | null {
  const ids = assignStepIds(rawSteps);
  const steps: Step[] = [];
  let complete = true;
  for (const [index, raw] of rawSteps.entries()) {
    const step = raw === null ? null : resolveStep(raw, index, ids[index]!, rawSteps, agents, issues);
    if (step === null) {
      complete = false;
      continue;
    }
    steps.push(step);
  }
  return complete ? steps : null;
}

function resolveStep(
  raw: RawStep,
  index: number,
  id: string,
  rawSteps: readonly (RawStep | null)[],
  agents: ParsedAgents,
  issues: IssueCollector,
): Step | null {
  const onFail = resolveFailurePolicy(raw, index, rawSteps, agents, issues);
  if (raw.kind === "gate") {
    if (onFail === undefined) {
      return null;
    }
    return {
      kind: "gate",
      index,
      id,
      commands: raw.gate,
      onFail,
      timeoutMs: raw.timeout ?? DEFAULT_GATE_COMMAND_TIMEOUT_MS,
    };
  }
  return resolveAgentStep(raw, index, id, onFail, agents, issues);
}

function resolveAgentStep(
  raw: RawAgentStep,
  index: number,
  id: string,
  onFail: FailurePolicy | null | undefined,
  agents: ParsedAgents,
  issues: IssueCollector,
): Step | null {
  const path = ["flow", index];
  const agent = agents.valid.get(raw.agent);
  if (agent === undefined) {
    if (!agents.declared.has(raw.agent)) {
      issues.error([...path, "agent"], unknownAgentMessage(raw.agent, agents.declared));
    }
    return null;
  }
  if (onFail === undefined) {
    return null;
  }
  if (onFail?.kind === "goto" && !agent.verdict) {
    issues.error(
      [...path, "on_fail"],
      `agent "${agent.name}" has no verdict, so this step only fails on harness errors, which are never sent to another agent: use on_fail: ${RETRY}`,
    );
    return null;
  }
  return { kind: "agent", index, id, agent, onFail, timeoutMs: raw.timeout ?? DEFAULT_AGENT_TIMEOUT_MS };
}

function resolveFailurePolicy(
  raw: RawStep,
  index: number,
  rawSteps: readonly (RawStep | null)[],
  agents: ParsedAgents,
  issues: IssueCollector,
): FailurePolicy | null | undefined {
  if (raw.on_fail === undefined) {
    return absentOnFail(raw, index, issues);
  }
  const max = raw.max ?? DEFAULT_MAX_FAILURES;
  if (raw.on_fail === RETRY) {
    return { kind: "retry", max };
  }
  if (!agents.declared.has(raw.on_fail)) {
    issues.error(
      ["flow", index, "on_fail"],
      `must be "${RETRY}" or the name of an agent; ${unknownAgentMessage(raw.on_fail, agents.declared)}`,
    );
    return undefined;
  }
  return onFailTarget(raw.on_fail, index, max, rawSteps, issues);
}

function absentOnFail(raw: RawStep, index: number, issues: IssueCollector): FailurePolicy | null | undefined {
  if (raw.max !== undefined) {
    issues.error(["flow", index, "max"], "has no effect without on_fail");
    return undefined;
  }
  return null;
}

function onFailTarget(
  agent: string,
  index: number,
  max: number,
  rawSteps: readonly (RawStep | null)[],
  issues: IssueCollector,
): FailurePolicy | undefined {
  const targetIndex = earlierAgentIndex(agent, index, rawSteps);
  if (targetIndex === -1) {
    issues.error(
      ["flow", index, "on_fail"],
      `agent "${agent}" does not run at or before this step: on_fail can only send work back to an earlier agent`,
    );
    return undefined;
  }
  if (targetIndex === index) {
    return { kind: "retry", max };
  }
  return { kind: "goto", agent, stepIndex: targetIndex, max };
}

function earlierAgentIndex(agent: string, index: number, rawSteps: readonly (RawStep | null)[]): number {
  return rawSteps.findLastIndex(
    (candidate, candidateIndex) => candidateIndex <= index && candidate?.kind === "agent" && candidate.agent === agent,
  );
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

export function reportWarnings(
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

  const lastGate = flow.findLastIndex((step) => step.kind === "gate");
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
