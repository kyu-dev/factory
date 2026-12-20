import { appendFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Harness, HarnessInvocation } from "../../src/harness/harness.ts";
import { parseProjectConfig } from "../../src/project/config.ts";
import { executionDirectory, projectPaths } from "../../src/project/paths.ts";
import { detailRun, type ExecutionDetails } from "../../src/run/details.ts";
import { executeRun } from "../../src/run/executor.ts";
import { buildPipeline } from "../../src/run/pipeline.ts";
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

async function createRunOf(config: unknown): Promise<RunLocation> {
  const source = `${JSON.stringify(config, null, 2)}\n`;
  const parsed = parseProjectConfig(source);
  if (parsed.config === null) {
    throw new Error(JSON.stringify(parsed.errors));
  }
  const project = projectPaths(temporaryDirectory(), "demo");
  await writeFiles(project.root, { "project.json": source });
  return createRun(project, buildPipeline(parsed.config), "Add the feature", new Date());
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
  it("describes the fixed pipeline and every step execution of a run", async () => {
    const repository = await createRepository();
    const config = {
      project: repository,
      setup: ["true"],
      checks: ["test -f feature.txt"],
      coder: { harness: "claude-code" },
      reviewer: { harness: "claude-code" },
      maxIterations: 2,
    };
    const location = await createRunOf(config);
    const harness = scriptedHarness([
      async () => undefined,
      async (invocation) => writeFile(join(invocation.cwd, "feature.txt"), "x"),
      async (invocation) => writeFile(invocation.env["FACTORY_VERDICT_PATH"]!, JSON.stringify({ pass: true })),
    ]);
    const state = await executeRun({
      pipeline: buildPipeline(parseProjectConfig(`${JSON.stringify(config)}\n`).config!),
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
      { id: "coder", kind: "agent", agent: "coder", verdict: false, commands: null, onFail: { action: "retry", target: "coder", max: 2 } },
      {
        id: "checks",
        kind: "gate",
        agent: null,
        verdict: null,
        commands: ["test -f feature.txt"],
        onFail: { action: "goto", target: "coder", max: 2 },
      },
      {
        id: "reviewer",
        kind: "agent",
        agent: "reviewer",
        verdict: true,
        commands: null,
        onFail: { action: "goto", target: "coder", max: 2 },
      },
    ]);
    expect(details.setup).toEqual({ startedAt: expect.any(String), finishedAt: expect.any(String), ok: true });
    expect(details.executions).toEqual([
      finishedExecution(location, 1, "coder", {}),
      finishedExecution(location, 2, "checks", {
        kind: "gate",
        outcome: "rejected",
        summary: "1 of 1 command(s) failed: `test -f feature.txt`",
        failure: { action: "goto", target: "coder", failures: 1, max: 2 },
      }),
      finishedExecution(location, 3, "coder", {}),
      finishedExecution(location, 4, "checks", { kind: "gate", summary: "1 command(s) passed" }),
      finishedExecution(location, 5, "reviewer", {
        summary: 'agent "reviewer" approved',
        commit: state.checkpoints[0]!.commit,
      }),
    ]);
    expect(details).toMatchObject({ id: state.id, status: "succeeded", checkpoints: state.checkpoints });
  });

  it("leaves a running step without outcome and skips a partial last line", async () => {
    const location = await createRunOf({
      project: "/repository",
      setup: [],
      checks: ["true"],
      coder: { harness: "claude-code" },
    });
    const directory = executionDirectory(location.run, 1, "checks");
    await appendRunEvent(location.run, { type: "setup_started", commands: ["true"] }, new Date("2026-01-01T00:00:00Z"));
    await appendRunEvent(location.run, { type: "setup_finished", ok: true, log: "setup.log" }, new Date("2026-01-01T00:00:01Z"));
    await appendRunEvent(
      location.run,
      { type: "step_started", stepId: "checks", kind: "gate", execution: 1, directory },
      new Date("2026-01-01T00:00:02Z"),
    );
    await appendFile(location.run.events, '{"at":"2026-01-01T00:00:03.000Z","type":"step_fin');

    const details = await detailRun(location, await readRunState(location.run));

    expect(details.setup).toEqual({ startedAt: "2026-01-01T00:00:00.000Z", finishedAt: "2026-01-01T00:00:01.000Z", ok: true });
    expect(details.executions).toEqual([
      {
        sequence: 1,
        stepId: "checks",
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

  it("has no flow when the run's project.json is missing or invalid", async () => {
    const location = await createRunOf({
      project: "/repository",
      setup: [],
      checks: ["true"],
      coder: { harness: "claude-code" },
    });

    const missing = await detailRun(location, await readRunState(location.run));
    expect(missing).toMatchObject({ flow: null, setup: null, executions: [] });

    await writeFile(location.run.configSnapshot, "{");
    const invalid = await detailRun(location, await readRunState(location.run));
    expect(invalid.flow).toBeNull();
  });
});
