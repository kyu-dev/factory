import { appendFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseFactory } from "../../src/factory/parse.ts";
import type { Harness, HarnessInvocation } from "../../src/harness/harness.ts";
import { executionDirectory, projectPaths } from "../../src/project/paths.ts";
import { detailRun, type ExecutionDetails } from "../../src/run/details.ts";
import { executeRun } from "../../src/run/executor.ts";
import { appendRunEvent, createRun, readRunState, type RunLocation } from "../../src/run/run-store.ts";
import { createRepository, temporaryDirectory, writeFiles } from "../helpers.ts";

type Action = (invocation: HarnessInvocation) => Promise<void>;

function scriptedHarness(script: Action[]): Harness {
  let calls = 0;
  return {
    name: "claude-code",
    binary: "scripted",
    invoke: async (invocation) => {
      invocation.onSessionStarted();
      await script[calls++]?.(invocation);
      return { ok: true, output: "done" };
    },
  };
}

async function createRunOf(source: string): Promise<RunLocation> {
  const factory = parseFactory(source).factory;
  if (factory === null) {
    throw new Error("invalid factory");
  }
  const project = projectPaths(temporaryDirectory(), "demo");
  await writeFiles(project.root, { "factory.yaml": source });
  return createRun(project, factory, "Add the feature", new Date());
}

function finishedExecution(location: RunLocation, sequence: number, stepId: string, fields: Partial<ExecutionDetails>) {
  return {
    sequence,
    stepId,
    kind: "agent",
    startedAt: expect.any(String),
    finishedAt: expect.any(String),
    outcome: "passed",
    summary: expect.any(String),
    directory: executionDirectory(location.run, sequence, stepId),
    failure: null,
    commit: null,
    ...fields,
  };
}

describe("detailRun", () => {
  it("describes the flow and every step execution of a run", async () => {
    const repository = await createRepository();
    const source = `project: ${repository}
setup:
  - "true"
agents:
  coder: { harness: claude-code, prompt: code }
  reviewer: { harness: claude-code, prompt: review, verdict: true }
flow:
  - agent: coder
    on_fail: retry
  - gate: [test -f feature.txt]
    on_fail: coder
    max: 2
  - agent: reviewer
`;
    const location = await createRunOf(source);
    const harness = scriptedHarness([
      async () => undefined,
      async (invocation) => writeFile(join(invocation.cwd, "feature.txt"), "x"),
      async (invocation) => writeFile(invocation.env["FACTORY_VERDICT_PATH"]!, JSON.stringify({ pass: true })),
    ]);
    const state = await executeRun({
      factory: parseFactory(source).factory!,
      project: location.project,
      run: location.run,
      harnesses: new Map([[harness.name, harness]]),
      env: { PATH: process.env["PATH"] ?? "" },
      signal: new AbortController().signal,
      onEvent: () => undefined,
      clock: () => new Date(),
    });
    expect(state.status).toBe("succeeded");

    const details = await detailRun(location, state);

    expect(details.flow).toEqual([
      { id: "coder", kind: "agent", agent: "coder", verdict: false, commands: null, onFail: { action: "retry", target: "coder", max: 3 } },
      {
        id: "gate",
        kind: "gate",
        agent: null,
        verdict: null,
        commands: ["test -f feature.txt"],
        onFail: { action: "goto", target: "coder", max: 2 },
      },
      { id: "reviewer", kind: "agent", agent: "reviewer", verdict: true, commands: null, onFail: null },
    ]);
    expect(details.setup).toEqual({ startedAt: expect.any(String), finishedAt: expect.any(String), ok: true });
    expect(details.executions).toEqual([
      finishedExecution(location, 1, "coder", {}),
      finishedExecution(location, 2, "gate", {
        kind: "gate",
        outcome: "rejected",
        summary: "1 of 1 command(s) failed: `test -f feature.txt`",
        failure: { action: "goto", target: "coder", failures: 1, max: 2 },
      }),
      finishedExecution(location, 3, "coder", {}),
      finishedExecution(location, 4, "gate", {
        kind: "gate",
        summary: "1 command(s) passed",
        commit: state.checkpoints[0]!.commit,
      }),
      finishedExecution(location, 5, "reviewer", { summary: 'agent "reviewer" approved' }),
    ]);
    expect(details).toMatchObject({ id: state.id, status: "succeeded", checkpoints: state.checkpoints });
  });

  it("leaves a running step without outcome and skips a partial last line", async () => {
    const location = await createRunOf(`project: /repository\nflow:\n  - gate: ["true"]\n`);
    const directory = executionDirectory(location.run, 1, "gate");
    await appendRunEvent(location.run, { type: "setup_started", commands: ["true"] }, new Date("2026-01-01T00:00:00Z"));
    await appendRunEvent(location.run, { type: "setup_finished", ok: true, log: "setup.log" }, new Date("2026-01-01T00:00:01Z"));
    await appendRunEvent(
      location.run,
      { type: "step_started", stepId: "gate", kind: "gate", execution: 1, directory },
      new Date("2026-01-01T00:00:02Z"),
    );
    await appendFile(location.run.events, '{"at":"2026-01-01T00:00:03.000Z","type":"step_fin');

    const details = await detailRun(location, await readRunState(location.run));

    expect(details.setup).toEqual({ startedAt: "2026-01-01T00:00:00.000Z", finishedAt: "2026-01-01T00:00:01.000Z", ok: true });
    expect(details.executions).toEqual([
      {
        sequence: 1,
        stepId: "gate",
        kind: "gate",
        startedAt: "2026-01-01T00:00:02.000Z",
        finishedAt: null,
        outcome: null,
        summary: null,
        directory,
        failure: null,
        commit: null,
      },
    ]);
  });

  it("has no flow when the run's factory.yaml is missing or invalid", async () => {
    const location = await createRunOf(`project: /repository\nflow:\n  - gate: ["true"]\n`);

    const missing = await detailRun(location, await readRunState(location.run));
    expect(missing).toMatchObject({ flow: null, setup: null, executions: [] });

    await writeFile(location.run.factorySnapshot, "flow: [");
    const invalid = await detailRun(location, await readRunState(location.run));
    expect(invalid.flow).toBeNull();
  });
});
