import type { RunState } from "./state.js";

export type StepOutcome =
  | { kind: "setupDone"; baseCommit: string }
  | { kind: "coded" }
  | { kind: "gatesPassed" }
  | { kind: "gatesFailed"; feedback: string }
  | { kind: "committed"; commit: string | null }
  | { kind: "accepted" }
  | { kind: "rejected"; feedback: string }
  | { kind: "failed"; error: string };

export type StateChange = Partial<RunState>;

export function nextState(
  state: RunState,
  outcome: StepOutcome,
  maxIterations: number,
): StateChange {
  switch (outcome.kind) {
    case "setupDone":
      return { step: "coder", baseCommit: outcome.baseCommit };
    case "coded":
      return { step: "gates" };
    case "gatesPassed":
      return { step: "commit" };
    case "gatesFailed":
      return sendBack(state, outcome.feedback, maxIterations);
    case "committed":
      return { step: "reviewer", lastCommit: outcome.commit ?? state.lastCommit };
    case "accepted":
      return { status: "succeeded", feedback: null };
    case "rejected":
      return sendBack(state, outcome.feedback, maxIterations);
    case "failed":
      return { status: "failed", error: outcome.error };
  }
}

export function sendBack(state: RunState, feedback: string, maxIterations: number): StateChange {
  if (state.iteration >= maxIterations) {
    return { status: "failed", feedback, error: `Iteration budget spent (${maxIterations})` };
  }
  return { step: "coder", iteration: state.iteration + 1, feedback };
}

export function stopped(error: unknown, aborted: boolean): StateChange {
  if (aborted) return { status: "interrupted", error: "The run was stopped" };
  return { status: "failed", error: error instanceof Error ? error.message : String(error) };
}

export function restarted(): StateChange {
  return { status: "running", error: null };
}

export function isResumable(state: RunState): boolean {
  return state.status !== "succeeded";
}
