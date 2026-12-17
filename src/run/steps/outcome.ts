import { errorFeedback } from "../feedback.ts";
import type { Feedback } from "../state.ts";

export type StepOutcome =
  | { kind: "passed"; summary: string }
  | { kind: "rejected"; summary: string; feedback: Feedback }
  | { kind: "errored"; summary: string; feedback: Feedback };

export function passed(summary: string): StepOutcome {
  return { kind: "passed", summary };
}

export function rejected(summary: string, feedback: Feedback): StepOutcome {
  return { kind: "rejected", summary, feedback };
}

export function errored(stepId: string, message: string): StepOutcome {
  return { kind: "errored", summary: message, feedback: errorFeedback(stepId, message) };
}
