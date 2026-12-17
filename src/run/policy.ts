import type { Step } from "../factory/factory.ts";

export type FailureKind = "rejected" | "errored";

export type FailureDecision =
  | { action: "retry" }
  | { action: "goto"; stepIndex: number }
  | { action: "stop"; reason: string };

export function decideOnFailure(step: Step, kind: FailureKind, handledFailures: number): FailureDecision {
  const policy = step.onFail;
  if (policy === null) {
    return { action: "stop", reason: `step "${step.id}" failed and has no on_fail policy` };
  }
  if (handledFailures >= policy.max) {
    return {
      action: "stop",
      reason: `step "${step.id}" failed again after its on_fail policy was used ${handledFailures} time(s) (max: ${policy.max})`,
    };
  }
  if (policy.kind === "retry") {
    return { action: "retry" };
  }
  if (kind === "errored") {
    return {
      action: "stop",
      reason: `step "${step.id}" ended with an error; errors are retried only with on_fail: retry, never sent to agent "${policy.agent}"`,
    };
  }
  return { action: "goto", stepIndex: policy.stepIndex };
}
