import { describe, expect, it } from "vitest";
import { parseFactory } from "../../src/factory/parse.ts";

const SPEC_EXAMPLE = `project: /Users/me/code/project

agents:
  coder:
    harness: claude-code
    prompt: "Implement the requested feature"

  reviewer:
    harness: claude-code
    prompt: "Review the code"
    verdict: true

flow:
  - agent: coder
    on_fail: retry
    max: 3

  - gate:
      - npm test
      - npm run lint
    on_fail: coder

  - agent: reviewer
    on_fail: coder
    max: 2
`;

function errorsOf(source: string) {
  return parseFactory(source).errors.map(({ path, line, message }) => ({ path, line, message }));
}

describe("parseFactory", () => {
  it("resolves the example of the specification", () => {
    const result = parseFactory(SPEC_EXAMPLE);

    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.factory?.setup).toEqual([]);
    expect(result.factory?.flow.map((step) => ({ id: step.id, kind: step.kind, onFail: step.onFail }))).toEqual([
      { id: "coder", kind: "agent", onFail: { kind: "retry", max: 3 } },
      { id: "gate", kind: "gate", onFail: { kind: "goto", agent: "coder", stepIndex: 0, max: 3 } },
      { id: "reviewer", kind: "agent", onFail: { kind: "goto", agent: "coder", stepIndex: 0, max: 2 } },
    ]);
    expect(result.factory?.flow.map((step) => step.timeoutMs)).toEqual([7_200_000, 1_800_000, 7_200_000]);
    expect(result.factory?.agents.get("reviewer")).toEqual({
      name: "reviewer",
      harness: "claude-code",
      prompt: "Review the code",
      verdict: true,
      model: null,
      args: [],
    });
  });

  it("reports YAML syntax errors with their position", () => {
    expect(errorsOf("project: [")).toEqual([
      { path: "", line: 1, message: expect.stringContaining("Flow sequence") },
    ]);
  });

  it("reports unknown keys with a suggestion and the line of the key", () => {
    const source = SPEC_EXAMPLE.replace("    on_fail: retry\n    max: 3", "    onfail: retry");

    expect(errorsOf(source)).toEqual([
      {
        path: "flow[0].onfail",
        line: 15,
        message: 'unknown key "onfail" (did you mean "on_fail"?); allowed keys: agent, on_fail, max, timeout',
      },
    ]);
  });

  it("reports missing and invalid fields of agents", () => {
    const source = `project: relative/path
agents:
  coder:
    harness: codex
  Bad:
    harness: pi
    prompt: x
flow:
  - agent: coder
`;

    expect(errorsOf(source)).toEqual([
      { path: "project", line: 1, message: "must be an absolute path" },
      { path: "agents.coder.prompt", line: 4, message: "is required" },
      { path: "agents.coder.harness", line: 4, message: "must be one of: claude-code, pi" },
      { path: "agents.Bad", line: 5, message: 'invalid agent name "Bad": use lowercase letters, digits, "-" and "_"' },
    ]);
  });

  it("rejects unknown agents in the flow and in on_fail", () => {
    const source = SPEC_EXAMPLE.replace("  - agent: reviewer\n    on_fail: coder", "  - agent: reviwer\n    on_fail: coderr");

    expect(errorsOf(source)).toEqual([
      {
        path: "flow[2].agent",
        line: 23,
        message: 'unknown agent "reviwer" (did you mean "reviewer"?); defined agents: coder, reviewer',
      },
      {
        path: "flow[2].on_fail",
        line: 24,
        message: 'must be "retry" or the name of an agent; unknown agent "coderr" (did you mean "coder"?); defined agents: coder, reviewer',
      },
    ]);
  });

  it("only sends failures back to agents that run earlier", () => {
    const source = `project: /repo
agents:
  coder: { harness: pi, prompt: code }
flow:
  - gate: [npm test]
    on_fail: coder
  - agent: coder
`;

    expect(errorsOf(source)).toEqual([
      {
        path: "flow[0].on_fail",
        line: 6,
        message: 'agent "coder" does not run at or before this step: on_fail can only send work back to an earlier agent',
      },
    ]);
  });

  it("refuses to route harness errors of agents without verdict to another agent", () => {
    const source = `project: /repo
agents:
  planner: { harness: pi, prompt: plan }
  coder: { harness: pi, prompt: code }
flow:
  - agent: planner
  - agent: coder
    on_fail: planner
  - gate: [npm test]
`;

    expect(errorsOf(source)).toEqual([
      {
        path: "flow[1].on_fail",
        line: 8,
        message:
          'agent "coder" has no verdict, so this step only fails on harness errors, which are never sent to another agent: use on_fail: retry',
      },
    ]);
  });

  it("rejects max without on_fail, empty gates and unknown placeholders", () => {
    const source = `project: /repo
agents:
  coder: { harness: pi, prompt: "Do {{task}} with {{spec}}" }
flow:
  - agent: coder
    max: 2
  - gate: []
`;

    expect(errorsOf(source)).toEqual([
      { path: "agents.coder.prompt", line: 3, message: "unknown placeholder {{spec}}; available: {{task}}" },
      { path: "flow[0].max", line: 6, message: "has no effect without on_fail" },
      { path: "flow[1].gate", line: 7, message: "must contain at least one command" },
    ]);
  });

  it("reads step timeouts and rejects invalid ones", () => {
    const valid = parseFactory(`project: /repo
agents:
  coder: { harness: pi, prompt: code }
flow:
  - agent: coder
    timeout: 45m
  - gate: [npm test]
    timeout: 90s
`);
    expect(valid.factory?.flow.map((step) => step.timeoutMs)).toEqual([2_700_000, 90_000]);

    const source = `project: /repo
agents:
  coder: { harness: pi, prompt: code }
flow:
  - agent: coder
    timeout: 30
  - gate: [npm test]
    timeout: 2d
  - gate: [npm run lint]
    timeout: 25h
`;
    expect(errorsOf(source)).toEqual([
      { path: "flow[0].timeout", line: 6, message: "must be a duration such as 90s, 30m or 2h" },
      { path: "flow[1].timeout", line: 8, message: "must be a duration such as 90s, 30m or 2h" },
      { path: "flow[2].timeout", line: 10, message: "must be at most 24h" },
    ]);
  });

  it("rejects steps that are neither agents nor gates", () => {
    expect(errorsOf("project: /repo\nflow:\n  - agent: a\n    gate: [x]\n  - name: x\n  - 3\n")).toEqual([
      { path: "flow[0]", line: 3, message: "must define either `agent` or `gate`, not both" },
      { path: "flow[1]", line: 5, message: "must define either `agent` or `gate`" },
      { path: "flow[2]", line: 6, message: "must be a mapping with either `agent` or `gate`" },
    ]);
  });

  it("explains how to keep YAML booleans and numbers as commands", () => {
    expect(errorsOf("project: /repo\nflow:\n  - gate: [true, 42]\n")).toEqual([
      {
        path: "flow[0].gate[0]",
        line: 3,
        message: "must be a string: YAML read true as a boolean, quote it to keep it as text",
      },
      {
        path: "flow[0].gate[1]",
        line: 3,
        message: "must be a string: YAML read 42 as a number, quote it to keep it as text",
      },
    ]);
  });

  it("reserves retry as a keyword", () => {
    expect(errorsOf("project: /repo\nagents:\n  retry: { harness: pi, prompt: x }\nflow:\n  - gate: [x]\n")).toEqual([
      { path: "agents.retry", line: 3, message: '"retry" is reserved for on_fail and cannot name an agent' },
    ]);
  });

  it("gives unique ids to repeated steps and targets the nearest earlier agent", () => {
    const source = `project: /repo
agents:
  coder: { harness: pi, prompt: code }
  reviewer: { harness: pi, prompt: review, verdict: true }
flow:
  - agent: coder
  - gate: [npm test]
    on_fail: coder
  - agent: coder
    on_fail: coder
  - gate: [npm run e2e]
    on_fail: coder
  - agent: reviewer
    on_fail: coder
`;
    const flow = parseFactory(source).factory?.flow;

    expect(flow?.map((step) => step.id)).toEqual(["coder", "gate", "coder-2", "gate-2", "reviewer"]);
    expect(flow?.map((step) => step.onFail)).toEqual([
      null,
      { kind: "goto", agent: "coder", stepIndex: 0, max: 3 },
      { kind: "retry", max: 3 },
      { kind: "goto", agent: "coder", stepIndex: 2, max: 3 },
      { kind: "goto", agent: "coder", stepIndex: 2, max: 3 },
    ]);
  });

  it("warns about unused agents, missing gates and uncommitted agents", () => {
    const withoutGate = `project: /repo
agents:
  coder: { harness: pi, prompt: code }
  unused: { harness: pi, prompt: x }
flow:
  - agent: coder
`;
    expect(parseFactory(withoutGate).warnings.map((warning) => warning.message)).toEqual([
      "is never used in the flow",
      "has no gate: the factory commits only when a gate passes, so nothing will be committed",
    ]);

    const agentAfterGate = `project: /repo
agents:
  coder: { harness: pi, prompt: code }
  doc: { harness: pi, prompt: document }
flow:
  - agent: coder
  - gate: [npm test]
  - agent: doc
`;
    expect(parseFactory(agentAfterGate).warnings).toEqual([
      {
        path: "flow[2]",
        line: 8,
        column: 5,
        message: 'changes made by agent "doc" after the last gate are never committed',
      },
    ]);
  });

  it("accepts empty setup and agents sections", () => {
    const result = parseFactory("project: /repo\nsetup:\nagents:\nflow:\n  - gate: [make test]\n");

    expect(result.errors).toEqual([]);
    expect(result.factory?.agents.size).toBe(0);
  });
});
