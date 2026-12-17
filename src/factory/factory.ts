import type { HarnessName } from "../harness/harness.ts";

export const RETRY = "retry";
export const DEFAULT_MAX_FAILURES = 3;

export interface AgentDefinition {
  name: string;
  harness: HarnessName;
  prompt: string;
  verdict: boolean;
  model: string | null;
  args: readonly string[];
}

export type FailurePolicy =
  | { kind: "retry"; max: number }
  | { kind: "goto"; agent: string; stepIndex: number; max: number };

interface StepCommon {
  index: number;
  id: string;
  onFail: FailurePolicy | null;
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

export interface Factory {
  project: string;
  setup: readonly string[];
  agents: ReadonlyMap<string, AgentDefinition>;
  flow: readonly Step[];
}
