import { describe, expect, it } from "vitest";
import type { AgentDefinition, Step } from "../../src/factory/factory.ts";
import { decideOnFailure } from "../../src/run/policy.ts";

const reviewer: AgentDefinition = {
  name: "reviewer",
  harness: "pi",
  prompt: "review",
  verdict: true,
  model: null,
  args: [],
};

function agentStep(onFail: Step["onFail"]): Step {
  return { kind: "agent", index: 2, id: "reviewer", agent: reviewer, onFail, timeoutMs: 60_000 };
}

describe("decideOnFailure", () => {
  it("stops when the step has no on_fail policy", () => {
    expect(decideOnFailure(agentStep(null), "rejected", 0)).toEqual({
      action: "stop",
      reason: 'step "reviewer" failed and has no on_fail policy',
    });
  });

  it("retries until max failures were handled", () => {
    const step = agentStep({ kind: "retry", max: 2 });

    expect(decideOnFailure(step, "errored", 0)).toEqual({ action: "retry" });
    expect(decideOnFailure(step, "rejected", 1)).toEqual({ action: "retry" });
    expect(decideOnFailure(step, "rejected", 2)).toEqual({
      action: "stop",
      reason: 'step "reviewer" failed again after its on_fail policy was used 2 time(s) (max: 2)',
    });
  });

  it("sends rejections back to the target agent", () => {
    const step = agentStep({ kind: "goto", agent: "coder", stepIndex: 0, max: 1 });

    expect(decideOnFailure(step, "rejected", 0)).toEqual({ action: "goto", stepIndex: 0 });
    expect(decideOnFailure(step, "rejected", 1).action).toBe("stop");
  });

  it("never sends errors to another agent", () => {
    const step = agentStep({ kind: "goto", agent: "coder", stepIndex: 0, max: 3 });

    expect(decideOnFailure(step, "errored", 0)).toEqual({
      action: "stop",
      reason: 'step "reviewer" ended with an error; errors are retried only with on_fail: retry, never sent to agent "coder"',
    });
  });
});
