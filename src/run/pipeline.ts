import type { HarnessName } from "../harness/harness.ts";
import type { HarnessConfig, ProjectConfig } from "../project/config.ts";

export const CODER_STEP_ID = "coder";
export const CHECKS_STEP_ID = "checks";
export const REVIEWER_STEP_ID = "reviewer";

export const DEFAULT_CODER_TIMEOUT_MS = 2 * 60 * 60 * 1000;
export const DEFAULT_REVIEWER_TIMEOUT_MS = 30 * 60 * 1000;
export const DEFAULT_CHECK_TIMEOUT_MS = 30 * 60 * 1000;

export const CODER_PROMPT = [
  "Implement this task in the repository.",
  "Follow the conventions of the codebase and add or update tests for the behavior you change.",
].join("\n");

export const REVIEWER_PROMPT = [
  "Review the changes made for this task.",
  "Check that they are correct, complete, safe, tested and consistent with the codebase.",
].join("\n");

export interface AgentDefinition {
  name: string;
  harness: HarnessName;
  prompt: string;
  verdict: boolean;
  model: string | null;
  args: readonly string[];
}

export interface FailurePolicy {
  action: "retry" | "goto";
  target: string;
  max: number;
}

interface StepCommon {
  index: number;
  id: string;
  timeoutMs: number;
  onFail: FailurePolicy;
}

export interface AgentStep extends StepCommon {
  kind: "agent";
  agent: AgentDefinition;
}

export interface GateStep extends StepCommon {
  kind: "gate";
  commands: readonly string[];
}

export type Step = AgentStep | GateStep;

export interface Pipeline {
  project: string;
  setup: readonly string[];
  maxIterations: number;
  steps: readonly Step[];
}

export function buildPipeline(config: ProjectConfig): Pipeline {
  const max = config.maxIterations;
  const steps: Step[] = [coderStep(config, max)];
  if (config.checks.length > 0) {
    steps.push(checksStep(config.checks, steps.length, max));
  }
  if (config.reviewer !== undefined) {
    steps.push(reviewerStep(config.reviewer, steps.length, max));
  }
  return { project: config.project, setup: config.setup, maxIterations: max, steps };
}

function coderStep(config: ProjectConfig, max: number): AgentStep {
  return agentStep(
    0,
    CODER_STEP_ID,
    agentDefinition(CODER_STEP_ID, config.coder, withProjectInstructions(CODER_PROMPT, config.coder.instructions), false),
    config.coder.timeout ?? DEFAULT_CODER_TIMEOUT_MS,
    { action: "retry", target: CODER_STEP_ID, max },
  );
}

function checksStep(commands: readonly string[], index: number, max: number): GateStep {
  return {
    index,
    id: CHECKS_STEP_ID,
    kind: "gate",
    commands,
    timeoutMs: DEFAULT_CHECK_TIMEOUT_MS,
    onFail: { action: "goto", target: CODER_STEP_ID, max },
  };
}

function reviewerStep(config: HarnessConfig, index: number, max: number): AgentStep {
  return agentStep(
    index,
    REVIEWER_STEP_ID,
    agentDefinition(REVIEWER_STEP_ID, config, withProjectInstructions(REVIEWER_PROMPT, config.instructions), true),
    config.timeout ?? DEFAULT_REVIEWER_TIMEOUT_MS,
    { action: "goto", target: CODER_STEP_ID, max },
  );
}

function agentStep(index: number, id: string, agent: AgentDefinition, timeoutMs: number, onFail: FailurePolicy): AgentStep {
  return { index, id, kind: "agent", agent, timeoutMs, onFail };
}

function withProjectInstructions(prompt: string, instructions: string | undefined): string {
  if (instructions === undefined) {
    return prompt;
  }
  return `${prompt}\n\n## Project instructions\n\n${instructions}`;
}

function agentDefinition(name: string, config: HarnessConfig, prompt: string, verdict: boolean): AgentDefinition {
  return {
    name,
    harness: config.harness,
    prompt,
    verdict,
    model: config.model ?? null,
    args: config.args,
  };
}
