import type { AgentName, RunState, StepRecord } from "./state.js";

export type StepOutcome = { summary: string } & (
  | { kind: "setupDone"; baseCommit: string }
  | { kind: "coded" }
  | { kind: "gatesPassed" }
  | { kind: "gatesFailed"; feedback: string }
  | { kind: "committed"; commit: string | null }
  | { kind: "accepted" }
  | { kind: "rejected"; feedback: string }
  | { kind: "failed"; error: string }
);

export type StateChange = Partial<RunState>;

export interface StepAgent {
  harness: string;
  model?: string | undefined;
}

export function agentOfStep(step: RunState["step"]): AgentName | null {
  return step === "coder" || step === "reviewer" ? step : null;
}

export function stepStarted(state: RunState, agent: StepAgent | null, now: string): StateChange {
  const record: StepRecord = {
    iteration: state.iteration,
    step: state.step,
    startedAt: now,
    finishedAt: null,
    outcome: null,
    harness: agent?.harness ?? null,
    model: agent?.model ?? null,
    summary: null,
  };
  return { history: [...closeOpenSteps(state, "interrupted", null, now), record] };
}

export function stepFinished(state: RunState, outcome: StepOutcome, now: string): StateChange {
  return { history: closeOpenSteps(state, outcome.kind, outcome.summary, now) };
}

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

export function stopped(
  state: RunState,
  error: unknown,
  aborted: boolean,
  now: string,
): StateChange {
  const message = aborted
    ? "The run was stopped"
    : error instanceof Error
      ? error.message
      : String(error);
  const outcome = aborted ? "interrupted" : "failed";
  return {
    status: aborted ? "interrupted" : "failed",
    error: message,
    history: closeOpenSteps(state, outcome, message, now),
  };
}

function closeOpenSteps(
  state: RunState,
  outcome: NonNullable<StepRecord["outcome"]>,
  summary: string | null,
  now: string,
): StepRecord[] {
  return state.history.map((record) =>
    record.finishedAt === null ? { ...record, finishedAt: now, outcome, summary } : record,
  );
}

export function restarted(): StateChange {
  return { status: "running", error: null };
}

export function isResumable(state: RunState): boolean {
  return state.status !== "succeeded";
}
