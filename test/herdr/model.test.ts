import { describe, expect, it } from "vitest";
import {
  endedRuns,
  flowNodes,
  formatDuration,
  MAX_RUNS,
  orderRuns,
  parseVerdict,
  readCliResult,
  runActions,
  runDuration,
  touchesRuns,
  type Execution,
  type FlowStep,
  type Run,
  type RunDetails,
} from "../../herdr/model.js";

const START = Date.parse("2026-12-17T10:00:00.000Z");

function at(seconds: number): string {
  return new Date(START + seconds * 1000).toISOString();
}

function run(fields: Partial<Run> = {}): Run {
  return {
    id: "20261217-100000-aaaa",
    project: "demo",
    task: "Add the feature",
    status: "succeeded",
    step: null,
    createdAt: at(0),
    updatedAt: at(600),
    finishedAt: at(600),
    failures: {},
    error: null,
    branch: "factory/20261217-100000-aaaa",
    checkpoints: [],
    paths: { run: "/home/.factory/projects/demo/runs/20261217-100000-aaaa" },
    ...fields,
  };
}

const FLOW: FlowStep[] = [
  { id: "coder", kind: "agent", agent: "coder", commands: null, onFail: { action: "retry", target: "coder", max: 3 } },
  { id: "gate", kind: "gate", agent: null, commands: ["pnpm test", "pnpm lint"], onFail: { action: "goto", target: "coder", max: 3 } },
  { id: "reviewer", kind: "agent", agent: "reviewer", commands: null, onFail: null },
];

function execution(sequence: number, stepId: string, startedAt: number, finishedAt: number | null, outcome: Execution["outcome"]): Execution {
  return {
    stepId,
    startedAt: at(startedAt),
    finishedAt: finishedAt === null ? null : at(finishedAt),
    outcome,
    directory: `/runs/${String(sequence).padStart(4, "0")}-${stepId}`,
  };
}

function details(fields: Partial<RunDetails>): RunDetails {
  return {
    ...run(),
    flow: FLOW,
    setup: { startedAt: at(0), finishedAt: at(5), ok: true },
    executions: [],
    ...fields,
  };
}

describe("flowNodes", () => {
  it("describes a run that loops back once from the gate to the coder and then succeeds", () => {
    const looped = details({
      failures: { gate: 1 },
      executions: [
        execution(1, "coder", 5, 100, "passed"),
        execution(2, "gate", 100, 110, "rejected"),
        execution(3, "coder", 110, 200, "passed"),
        execution(4, "gate", 200, 215, "passed"),
        execution(5, "reviewer", 215, 300, "passed"),
      ],
    });

    expect(flowNodes(looped, START)).toEqual([
      {
        id: "coder",
        kind: "agent",
        title: "coder",
        commands: [],
        state: "passed",
        executions: 2,
        duration: 90_000,
        loop: { target: "coder", retry: true, failures: 0, max: 3 },
        directory: "/runs/0003-coder",
      },
      {
        id: "gate",
        kind: "gate",
        title: "gate",
        commands: ["pnpm test", "pnpm lint"],
        state: "passed",
        executions: 2,
        duration: 15_000,
        loop: { target: "coder", retry: false, failures: 1, max: 3 },
        directory: "/runs/0004-gate",
      },
      {
        id: "reviewer",
        kind: "agent",
        title: "reviewer",
        commands: [],
        state: "passed",
        executions: 1,
        duration: 85_000,
        loop: null,
        directory: "/runs/0005-reviewer",
      },
    ]);
  });

  it("shows the step in progress as running while the gate it came back from keeps its rejection", () => {
    const running = details({
      status: "running",
      finishedAt: null,
      failures: { gate: 1 },
      executions: [
        execution(1, "coder", 5, 100, "passed"),
        execution(2, "gate", 100, 110, "rejected"),
        execution(3, "coder", 110, null, null),
      ],
    });

    const nodes = flowNodes(running, START + 170_000);

    expect(nodes.map((node) => [node.id, node.state, node.executions, node.duration])).toEqual([
      ["coder", "running", 2, 60_000],
      ["gate", "rejected", 1, 10_000],
      ["reviewer", "pending", 0, null],
    ]);
  });

  it("shows the setup as a first node while it runs", () => {
    const settingUp = details({ status: "running", finishedAt: null, setup: { startedAt: at(0), finishedAt: null, ok: null } });

    const nodes = flowNodes(settingUp, START + 3_000);

    expect(nodes.map((node) => [node.id, node.state, node.duration])).toEqual([
      ["setup", "running", 3_000],
      ["coder", "pending", null],
      ["gate", "pending", null],
      ["reviewer", "pending", null],
    ]);
  });

  it("shows a failed setup and leaves the steps pending", () => {
    const failed = details({ status: "failed", setup: { startedAt: at(0), finishedAt: at(5), ok: false } });

    expect(flowNodes(failed, START).map((node) => [node.id, node.state])).toEqual([
      ["setup", "errored"],
      ["coder", "pending"],
      ["gate", "pending"],
      ["reviewer", "pending"],
    ]);
  });

  it("shows where a failed run stopped", () => {
    const failed = details({
      status: "failed",
      failures: { coder: 3 },
      executions: [
        execution(1, "coder", 5, 10, "errored"),
        execution(2, "coder", 10, 20, "errored"),
        execution(3, "coder", 20, 30, "errored"),
        execution(4, "coder", 30, 40, "errored"),
      ],
    });

    expect(flowNodes(failed, START).map((node) => [node.id, node.state, node.executions, node.loop])).toEqual([
      ["coder", "errored", 4, { target: "coder", retry: true, failures: 3, max: 3 }],
      ["gate", "pending", 0, { target: "coder", retry: false, failures: 0, max: 3 }],
      ["reviewer", "pending", 0, null],
    ]);
  });

  it("marks a step cut short by a crash as errored and one cut short by a stop as pending", () => {
    const cut = { executions: [execution(1, "coder", 5, null, null)], updatedAt: at(65) };

    expect(flowNodes(details({ ...cut, status: "failed" }), START)[0]).toMatchObject({ state: "errored", duration: 60_000 });
    expect(flowNodes(details({ ...cut, status: "interrupted" }), START)[0]).toMatchObject({ state: "pending", duration: 60_000 });
  });

  it("has no node without a flow", () => {
    expect(flowNodes(details({ flow: null }), START)).toEqual([]);
  });
});

describe("orderRuns", () => {
  it("lists running runs first, then the newest first", () => {
    const runs = [
      run({ id: "old-running", status: "running", createdAt: at(0) }),
      run({ id: "newest", status: "failed", createdAt: at(300) }),
      run({ id: "new-running", status: "running", createdAt: at(200) }),
      run({ id: "older", status: "succeeded", createdAt: at(100) }),
    ];

    expect(orderRuns(runs).map((entry) => entry.id)).toEqual(["new-running", "old-running", "newest", "older"]);
  });

  it("keeps at most 20 runs", () => {
    const runs = Array.from({ length: MAX_RUNS + 5 }, (_, index) => run({ id: `run-${index}`, createdAt: at(index) }));

    const ordered = orderRuns(runs);

    expect(ordered).toHaveLength(20);
    expect(ordered[0]?.id).toBe("run-24");
  });
});

describe("runActions", () => {
  it("offers the actions the status allows", () => {
    expect(runActions("running")).toEqual(["stop", "abandon"]);
    expect(runActions("failed")).toEqual(["resume", "abandon"]);
    expect(runActions("interrupted")).toEqual(["resume", "abandon"]);
    expect(runActions("queued")).toEqual(["resume", "abandon"]);
    expect(runActions("succeeded")).toEqual([]);
    expect(runActions("abandoned")).toEqual([]);
  });
});

describe("endedRuns", () => {
  it("reports only the runs seen running that are no longer running", () => {
    const runs = [
      run({ id: "finished", status: "succeeded" }),
      run({ id: "still", status: "running" }),
      run({ id: "unseen", status: "failed" }),
    ];

    expect(endedRuns(new Set(["finished", "still"]), runs).map((entry) => entry.id)).toEqual(["finished"]);
  });
});

describe("durations", () => {
  it("measures a run until it finished, until now while it runs, else until its last update", () => {
    expect(runDuration(run(), START + 999_000)).toBe(600_000);
    expect(runDuration(run({ status: "running", finishedAt: null }), START + 42_000)).toBe(42_000);
    expect(runDuration(run({ status: "interrupted", finishedAt: null, updatedAt: at(90) }), START + 999_000)).toBe(90_000);
  });

  it("formats durations", () => {
    expect(formatDuration(42_500)).toBe("42s");
    expect(formatDuration(220_000)).toBe("3m 40s");
    expect(formatDuration(3_900_000)).toBe("1h 05m");
  });
});

describe("readCliResult", () => {
  it("reads the JSON document of the CLI", () => {
    expect(readCliResult({ code: 0, stdout: '{ "runs": [] }', stderr: "" })).toEqual({ value: { runs: [] } });
  });

  it("keeps the error of a failed run as data when the CLI succeeds", () => {
    const status = '{ "id": "r1", "status": "failed", "error": { "message": "step failed", "stepId": "gate" } }';
    expect(readCliResult({ code: 0, stdout: status, stderr: "" })).toEqual({
      value: { id: "r1", status: "failed", error: { message: "step failed", stepId: "gate" } },
    });
  });

  it("reports the error of the CLI, invalid JSON and silent failures in one line", () => {
    const error = '{ "error": { "code": "RUN_NOT_FOUND", "message": "Run x not found" } }';
    expect(readCliResult({ code: 4, stdout: error, stderr: "" })).toEqual({ error: "Run x not found" });
    expect(readCliResult({ code: 0, stdout: "Usage: factory", stderr: "" })).toEqual({ error: "factory returned invalid JSON" });
    expect(readCliResult({ code: 70, stdout: "", stderr: "Error: boom\n    at main" })).toEqual({ error: "Error: boom" });
    expect(readCliResult({ code: 70, stdout: "", stderr: "" })).toEqual({ error: "factory exited with code 70" });
  });
});

describe("touchesRuns", () => {
  const folder = "/home/.factory/projects/demo/runs";

  it("reloads on the state, events and lock of a run, a new run or a full refresh", () => {
    expect(touchesRuns([`${folder}/r1/state.json`], folder)).toBe(true);
    expect(touchesRuns([`${folder}/r1/events.jsonl`], folder)).toBe(true);
    expect(touchesRuns([`${folder}/r1/lock`], folder)).toBe(true);
    expect(touchesRuns([`${folder}/r2`], folder)).toBe(true);
    expect(touchesRuns([folder], folder)).toBe(true);
  });

  it("ignores the logs an agent streams", () => {
    expect(touchesRuns([`${folder}/r1/0001-coder/agent.events.jsonl`, `${folder}/r1/process.log`], folder)).toBe(false);
  });
});

describe("parseVerdict", () => {
  it("reads the findings of a judge", () => {
    const text = '{ "pass": false, "findings": [{ "file": "src/x.ts", "line": 12, "issue": "Broken" }, { "file": "README.md", "issue": "Stale" }] }';

    expect(parseVerdict(text)).toEqual({
      pass: false,
      findings: [
        { file: "src/x.ts", line: 12, issue: "Broken" },
        { file: "README.md", line: null, issue: "Stale" },
      ],
    });
  });

  it("rejects what is not a verdict", () => {
    expect(parseVerdict("not json")).toBeNull();
    expect(parseVerdict('{ "findings": [] }')).toBeNull();
  });
});
