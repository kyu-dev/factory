import type { RunStatus } from "./state.ts";

export type StepOutcomeKind = "passed" | "rejected" | "errored";

export type RunEvent =
  | { type: "run_started"; resumed: boolean; pid: number }
  | {
      type: "workspace_ready";
      path: string;
      branch: string;
      baseCommit: string;
      envFiles: string[];
      skippedEnvFiles: string[];
    }
  | { type: "setup_started"; commands: readonly string[] }
  | { type: "setup_finished"; ok: boolean; log: string }
  | { type: "step_started"; stepId: string; kind: "agent" | "gate"; execution: number; directory: string }
  | { type: "step_finished"; stepId: string; outcome: StepOutcomeKind; summary: string }
  | { type: "failure_handled"; stepId: string; action: "retry" | "goto"; target: string; failures: number; max: number }
  | { type: "checkpoint"; stepId: string; commit: string | null }
  | { type: "run_finished"; status: RunStatus; error: string | null };

export type RunEventListener = (event: RunEvent) => void;

export type RecordedRunEvent = RunEvent & { at: string };
