import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AbortedError } from "../../src/errors.ts";
import type { Harness, HarnessInvocation, HarnessName, HarnessResult } from "../../src/harness/harness.ts";
import { parseProjectConfig } from "../../src/project/config.ts";
import { projectPaths } from "../../src/project/paths.ts";
import type { RunEvent } from "../../src/run/events.ts";
import { executeRun } from "../../src/run/executor.ts";
import { buildPipeline, type Pipeline } from "../../src/run/pipeline.ts";
import { createRun, readRunState, type RunLocation } from "../../src/run/run-store.ts";
import { createRepository, git, temporaryDirectory, writeFiles } from "../helpers.ts";

type Behavior = (invocation: HarnessInvocation, agent: string) => Promise<HarnessResult> | HarnessResult;

interface RecordedCall {
  agent: string;
  prompt: string;
  sessionId: string;
  resume: boolean;
  env: NodeJS.ProcessEnv;
}

class ScriptedHarness implements Harness {
  readonly name: HarnessName = "claude-code";
  readonly binary = "scripted";
  readonly calls: RecordedCall[] = [];
  private readonly script: Behavior[];

  constructor(script: Behavior[]) {
    this.script = script;
  }

  async invoke(invocation: HarnessInvocation): Promise<HarnessResult> {
    const agent = /You are the "([^"]+)" agent/.exec(invocation.prompt)?.[1] ?? "unknown";
    this.calls.push({
      agent,
      prompt: invocation.prompt,
      sessionId: invocation.session.id,
      resume: invocation.session.resume,
      env: invocation.env,
    });
    invocation.onSessionStarted();
    const behavior = this.script[this.calls.length - 1];
    if (behavior === undefined) {
      throw new Error(`Unexpected harness call #${this.calls.length} for agent ${agent}`);
    }
    return behavior(invocation, agent);
  }
}

const ok = (output = "done"): HarnessResult => ({ ok: true, output });

function writeInWorktree(path: string, content: string): Behavior {
  return async (invocation) => {
    await writeFile(join(invocation.cwd, path), content);
    return ok();
  };
}

function writeChanges(files: Record<string, string>, commitMessage?: string): Behavior {
  return async (invocation) => {
    await writeFiles(invocation.cwd, files);
    if (commitMessage !== undefined) {
      await writeFile(join(invocation.additionalDirectories[0]!, "commit-message.txt"), commitMessage);
    }
    return ok();
  };
}

function writeVerdict(verdict: unknown): Behavior {
  return async (invocation) => {
    await writeFile(invocation.env["FACTORY_VERDICT_PATH"]!, JSON.stringify(verdict));
    return ok();
  };
}

const doNothing: Behavior = () => ok();

interface Fixture {
  location: RunLocation;
  repository: string;
  events: RunEvent[];
  execute: (harness: Harness, signal?: AbortSignal, pipeline?: Pipeline) => ReturnType<typeof executeRun>;
  rewriteConfig: (config: unknown) => Promise<void>;
}

async function createFixture(config: (repository: string) => unknown, files: Record<string, string> = {}): Promise<Fixture> {
  const repository = await createRepository(files);
  const project = projectPaths(temporaryDirectory(), "demo");
  let source = `${JSON.stringify(config(repository), null, 2)}\n`;
  await writeFiles(project.root, { "project.json": source });
  const loadPipeline = () => {
    const parsed = parseProjectConfig(source);
    if (parsed.config === null) {
      throw new Error(JSON.stringify(parsed.errors));
    }
    return buildPipeline(parsed.config);
  };
  const location = await createRun(project, loadPipeline(), "Add the feature", new Date());
  const events: RunEvent[] = [];

  return {
    location,
    repository,
    events,
    execute: (harness, signal = new AbortController().signal, pipeline = loadPipeline()) =>
      executeRun({
        pipeline,
        project,
        run: location.run,
        harnesses: new Map([[harness.name, harness]]),
        env: { PATH: process.env["PATH"] ?? "" },
        signal,
        onEvent: (event) => events.push(event),
        clock: () => new Date(),
      }),
    rewriteConfig: async (next) => {
      source = `${JSON.stringify(next, null, 2)}\n`;
      await writeFiles(project.root, { "project.json": source });
    },
  };
}

function projectConfig(repository: string, overrides: Record<string, unknown> = {}) {
  return {
    project: repository,
    setup: ["touch installed.marker"],
    checks: ["test -f feature.txt", 'test -n "$FACTORY_RUN_ID" && test -f installed.marker'],
    coder: { harness: "claude-code" },
    reviewer: { harness: "claude-code" },
    maxIterations: 3,
    ...overrides,
  };
}

const REPOSITORY_FILES = {
  ".gitignore": "*.marker\n.env*\nnode_modules/\n",
  ".env": "SECRET=root\n",
  "apps/web/.env.local": "SECRET=web\n",
  "node_modules/pkg/.env": "SECRET=dependency\n",
};

describe("executeRun", () => {
  it("loops through checks and the reviewer until the work is accepted, then commits once", async () => {
    const fixture = await createFixture(projectConfig, REPOSITORY_FILES);
    const harness = new ScriptedHarness([
      doNothing,
      writeInWorktree("feature.txt", "v1"),
      writeVerdict({ pass: false, findings: [{ file: "feature.txt", issue: "v1 is outdated" }] }),
      writeInWorktree("feature.txt", "v2"),
      writeVerdict({ pass: true }),
    ]);

    const state = await fixture.execute(harness);

    expect(state.status).toBe("succeeded");
    expect(state.cursor).toBeNull();
    expect(state.failures).toEqual({ checks: 1, reviewer: 1 });
    expect(state.checkpoints).toHaveLength(1);
    expect(harness.calls.map((call) => call.agent)).toEqual(["coder", "coder", "reviewer", "coder", "reviewer"]);

    const [first, second, review, third, secondReview] = harness.calls;
    expect(first?.prompt).toContain("## Task\n\nAdd the feature");
    expect(first?.prompt).not.toContain("## Feedback");
    expect(second?.prompt).toContain('Gate "checks" failed: 1 of 2 command(s) did not pass.');
    expect(second?.prompt).toContain("`test -f feature.txt` failed (exit code 1)");
    expect(third?.prompt).toContain('Agent "reviewer" (step "reviewer") rejected the work:\n- feature.txt: v1 is outdated');
    expect(review?.prompt).not.toContain("## Feedback");
    expect(first?.prompt).toContain("commit-message.txt");
    expect(review?.prompt).not.toContain("commit message");
    expect([first, second, third].map((call) => call?.resume)).toEqual([false, true, true]);
    expect([review, secondReview].map((call) => call?.resume)).toEqual([false, true]);
    expect(new Set(harness.calls.map((call) => call.sessionId)).size).toBe(2);
    expect(first?.env["FACTORY_RUN_ID"]).toBe(state.id);
    const traceParents = harness.calls.map((call) => call.env["CC_LANGFUSE_TRACEPARENT"]?.split("-"));
    expect(new Set(traceParents.map((parts) => parts?.[1])).size).toBe(1);
    expect(new Set(traceParents.map((parts) => parts?.[2])).size).toBe(harness.calls.length);
    expect(review?.env["CC_LANGFUSE_TRACE_TAGS"]).toBe("factory,reviewer");
    expect(first?.env["LANGFUSE_PI_PARENT_SESSION_ID"]).toBe(state.id);

    const worktree = state.workspace!.path;
    expect(git(worktree, "rev-parse", "--abbrev-ref", "HEAD")).toBe(`factory/${state.id}`);
    expect(git(worktree, "log", "--format=%s", `${state.workspace!.baseCommit}..HEAD`)).toBe("factory: checkpoint");
    expect(git(worktree, "show", "HEAD:feature.txt")).toBe("v2");
    expect(git(worktree, "status", "--porcelain")).toBe("");
    expect(await readFile(join(worktree, ".env"), "utf8")).toBe("SECRET=root\n");
    expect(await readFile(join(worktree, "apps/web/.env.local"), "utf8")).toBe("SECRET=web\n");
    expect(git(worktree, "ls-files", ".env", "apps/web/.env.local", "installed.marker")).toBe("");
    expect(fixture.events.find((event) => event.type === "workspace_ready")).toMatchObject({
      envFiles: [".env", "apps/web/.env.local"],
      skippedEnvFiles: [],
    });
    expect(git(fixture.repository, "status", "--porcelain")).toBe("");
  });

  it("commits with the message written by the coder when there is no reviewer", async () => {
    const fixture = await createFixture((repository) =>
      projectConfig(repository, { setup: [], checks: ["true"], reviewer: undefined }),
    );
    const harness = new ScriptedHarness([writeChanges({ "feature.txt": "x" }, "\nfeat: add the feature\n\nWith a body.\n\n")]);

    const state = await fixture.execute(harness);

    expect(state.status).toBe("succeeded");
    expect(state.commitMessage).toBeNull();
    const message = git(state.workspace!.path, "log", "-1", "--format=%B");
    expect(message).toBe(`feat: add the feature\n\nWith a body.\n\nFactory-Run: ${state.id}\nFactory-Step: checks`);
  });

  it("reverts worktree changes made by the reviewer and stops", async () => {
    const fixture = await createFixture((repository) => projectConfig(repository, { setup: [], checks: ["test -f feature.txt"] }));
    const harness = new ScriptedHarness([
      writeInWorktree("feature.txt", "v1"),
      async (invocation) => {
        await writeFile(join(invocation.cwd, "feature.txt"), "reviewer edit");
        await writeFile(join(invocation.cwd, "notes.txt"), "extra");
        await writeFile(invocation.env["FACTORY_VERDICT_PATH"]!, JSON.stringify({ pass: true }));
        return ok();
      },
    ]);

    const state = await fixture.execute(harness);

    expect(state.status).toBe("failed");
    expect(state.error?.message).toContain('agent "reviewer" modified the worktree; the changes were reverted');
    expect(state.checkpoints).toEqual([]);
    expect(await readFile(join(state.workspace!.path, "feature.txt"), "utf8")).toBe("v1");
    expect(git(state.workspace!.path, "status", "--porcelain")).toBe("?? feature.txt");
  });

  it("reverts reviewer edits when the run is aborted so resume does not commit them", async () => {
    const fixture = await createFixture((repository) => projectConfig(repository, { setup: [], checks: ["test -f feature.txt"] }));
    const controller = new AbortController();
    const interruptedHarness = new ScriptedHarness([
      writeInWorktree("feature.txt", "v1"),
      async (invocation) => {
        await writeFile(join(invocation.cwd, "feature.txt"), "reviewer edit");
        await writeFile(join(invocation.cwd, "notes.txt"), "extra");
        controller.abort();
        throw new AbortedError();
      },
    ]);

    const interrupted = await fixture.execute(interruptedHarness, controller.signal);
    expect(interrupted.status).toBe("interrupted");
    expect(interrupted.cursor?.stepId).toBe("reviewer");
    expect(await readFile(join(interrupted.workspace!.path, "feature.txt"), "utf8")).toBe("v1");
    expect(git(interrupted.workspace!.path, "status", "--porcelain")).toBe("?? feature.txt");

    const resumed = await fixture.execute(new ScriptedHarness([writeVerdict({ pass: true })]));
    expect(resumed.status).toBe("succeeded");
    expect(git(resumed.workspace!.path, "show", "HEAD:feature.txt")).toBe("v1");
    expect(git(resumed.workspace!.path, "status", "--porcelain")).toBe("");
  });

  it("loads a state.json written before commit messages existed", async () => {
    const fixture = await createFixture((repository) => projectConfig(repository, { setup: [], checks: ["true"], reviewer: undefined }));
    const legacy = JSON.parse(await readFile(fixture.location.run.state, "utf8")) as Record<string, unknown>;
    delete legacy["commitMessage"];
    await writeFile(fixture.location.run.state, JSON.stringify(legacy));

    expect((await readRunState(fixture.location.run)).commitMessage).toBeNull();
    await expect(fixture.execute(new ScriptedHarness([doNothing]))).resolves.toMatchObject({ status: "succeeded" });
  });

  it("asks a reviewer once to repair a missing verdict", async () => {
    const fixture = await createFixture((repository) => projectConfig(repository, { setup: [], checks: ["true"] }));
    const harness = new ScriptedHarness([doNothing, doNothing, writeVerdict({ pass: true })]);

    const state = await fixture.execute(harness);

    expect(state.status).toBe("succeeded");
    expect(harness.calls[2]?.prompt).toContain("The factory could not read your verdict from");
    expect(harness.calls[2]?.prompt).toContain("the file does not exist");
    expect(harness.calls[2]?.resume).toBe(true);
  });

  it("stops the run when the reviewer errors instead of sending the work back", async () => {
    const fixture = await createFixture((repository) => projectConfig(repository, { setup: [], checks: ["true"] }));
    const harness = new ScriptedHarness([doNothing, doNothing, writeVerdict({ pass: false, findings: [] })]);

    const state = await fixture.execute(harness);

    expect(state.status).toBe("failed");
    expect(state.cursor?.stepId).toBe("reviewer");
    expect(state.error?.message).toContain("reviewer errors stop the run");
    expect(state.error?.message).toContain("must list at least one finding when pass is false");
  });

  it("retries a coder harness error with the error as feedback", async () => {
    const fixture = await createFixture((repository) =>
      projectConfig(repository, { setup: [], checks: ["test -f feature.txt"], reviewer: undefined, maxIterations: 1 }),
    );
    const harness = new ScriptedHarness([() => ({ ok: false, error: "overloaded" }), writeInWorktree("feature.txt", "x")]);

    const state = await fixture.execute(harness);

    expect(state.status).toBe("succeeded");
    expect(state.failures).toEqual({ coder: 1 });
    expect(harness.calls[1]?.prompt).toContain('Step "coder" ended with an error:\nclaude-code failed: overloaded');
  });

  it("stops a check that runs past its timeout and sends it back as feedback", async () => {
    const fixture = await createFixture((repository) =>
      projectConfig(repository, { setup: [], checks: ["test -f feature.txt || sleep 30"], reviewer: undefined }),
    );
    const pipeline = buildPipeline(parseProjectConfig(`${JSON.stringify(projectConfig(fixture.repository, { setup: [], checks: ["test -f feature.txt || sleep 30"], reviewer: undefined }))}\n`).config!);
    const timed: Pipeline = {
      ...pipeline,
      steps: pipeline.steps.map((step) => (step.kind === "gate" ? { ...step, timeoutMs: 1000 } : step)),
    };
    const harness = new ScriptedHarness([doNothing, writeInWorktree("feature.txt", "x")]);

    const state = await fixture.execute(harness, new AbortController().signal, timed);

    expect(state.status).toBe("succeeded");
    expect(harness.calls[1]?.prompt).toContain("`test -f feature.txt || sleep 30` failed (timed out after 1s)");
  });

  it("keeps the pending feedback when it retries a harness error", async () => {
    const fixture = await createFixture((repository) =>
      projectConfig(repository, { setup: [], checks: ["test -f feature.txt"], reviewer: undefined }),
    );
    const harness = new ScriptedHarness([
      doNothing,
      () => ({ ok: false, error: "overloaded" }),
      writeInWorktree("feature.txt", "x"),
    ]);

    const state = await fixture.execute(harness);

    expect(state.status).toBe("succeeded");
    const retried = harness.calls[2]?.prompt ?? "";
    expect(retried).toContain('Gate "checks" failed: 1 of 1 command(s) did not pass.');
    expect(retried).toContain('Step "coder" ended with an error:\nclaude-code failed: overloaded');
  });

  it("fails after max iterations and grants a fresh budget on resume", async () => {
    const fixture = await createFixture((repository) =>
      projectConfig(repository, { setup: [], checks: ["test -f feature.txt"], reviewer: undefined, maxIterations: 1 }),
    );

    const failed = await fixture.execute(new ScriptedHarness([doNothing, doNothing]));
    expect(failed.status).toBe("failed");
    expect(failed.cursor?.stepId).toBe("checks");
    expect(failed.error?.message).toContain('step "checks" failed again after sending work back 1 time(s) (max: 1)');

    const resumed = await fixture.execute(new ScriptedHarness([writeInWorktree("feature.txt", "x")]));
    expect(resumed.status).toBe("succeeded");
    expect(resumed.failures).toEqual({ checks: 1 });
    expect(resumed.checkpoints).toHaveLength(1);
  });

  it("marks an aborted run as interrupted and resumes the same step and session", async () => {
    const fixture = await createFixture((repository) =>
      projectConfig(repository, { setup: [], checks: ["test -f feature.txt"], reviewer: undefined }),
    );
    const controller = new AbortController();
    const interruptedHarness = new ScriptedHarness([
      () => {
        controller.abort();
        throw new AbortedError();
      },
    ]);

    const interrupted = await fixture.execute(interruptedHarness, controller.signal);
    expect(interrupted.status).toBe("interrupted");
    expect(interrupted.cursor?.stepId).toBe("coder");

    const harness = new ScriptedHarness([writeInWorktree("feature.txt", "x")]);
    const resumed = await fixture.execute(harness);
    expect(resumed.status).toBe("succeeded");
    expect(harness.calls[0]?.sessionId).toBe(interruptedHarness.calls[0]?.sessionId);
    expect(harness.calls[0]?.resume).toBe(true);
  });

  it("stops before the pipeline when setup fails and reruns setup on resume", async () => {
    const fixture = await createFixture(
      (repository) => projectConfig(repository, { setup: ["test -f ready.marker"], checks: ["true"], reviewer: undefined }),
      { ".gitignore": "*.marker\n" },
    );

    const failed = await fixture.execute(new ScriptedHarness([]));
    expect(failed.status).toBe("failed");
    expect(failed.setupCompleted).toBe(false);
    expect(failed.error).toEqual({
      message: expect.stringContaining("setup command `test -f ready.marker` failed (exit code 1)"),
      stepId: null,
    });

    await writeFile(join(failed.workspace!.path, "ready.marker"), "");
    const resumed = await fixture.execute(new ScriptedHarness([doNothing]));
    expect(resumed.status).toBe("succeeded");
    expect(resumed.checkpoints).toEqual([]);
  });

  it("refuses to resume when the pipeline changed under the run", async () => {
    const fixture = await createFixture((repository) =>
      projectConfig(repository, { setup: [], checks: ["false"], reviewer: undefined, maxIterations: 1 }),
    );
    await fixture.execute(new ScriptedHarness([doNothing, doNothing]));

    await fixture.rewriteConfig(projectConfig(fixture.repository, { setup: [], checks: ["true"], reviewer: undefined, maxIterations: 1 }));
    expect((await readRunState(fixture.location.run)).cursor).toEqual({ index: 1, stepId: "checks" });
    await expect(fixture.execute(new ScriptedHarness([]))).resolves.toMatchObject({ status: "succeeded" });

    const other = await createFixture((repository) =>
      projectConfig(repository, { setup: [], checks: ["false"], reviewer: undefined, maxIterations: 1 }),
    );
    await other.execute(new ScriptedHarness([doNothing, doNothing]));
    await other.rewriteConfig(projectConfig(other.repository, { setup: [], checks: [], reviewer: undefined }));
    await expect(other.execute(new ScriptedHarness([]))).rejects.toMatchObject({ code: "FLOW_CHANGED" });
  });

  it("refuses a second concurrent execution of the same run", async () => {
    const fixture = await createFixture((repository) => projectConfig(repository, { setup: [], checks: [], reviewer: undefined }));
    let concurrentAttempt: Promise<unknown> | undefined;
    const harness = new ScriptedHarness([
      () => {
        concurrentAttempt = fixture.execute(new ScriptedHarness([])).catch((error: unknown) => error);
        return concurrentAttempt.then(() => ok());
      },
    ]);

    await expect(fixture.execute(harness)).resolves.toMatchObject({ status: "succeeded" });
    await expect(concurrentAttempt).resolves.toMatchObject({ code: "RUN_LOCKED" });
  });

  it("fails clearly when the worktree was removed outside the factory", async () => {
    const fixture = await createFixture((repository) =>
      projectConfig(repository, { setup: [], checks: ["false"], reviewer: undefined, maxIterations: 1 }),
    );
    const failed = await fixture.execute(new ScriptedHarness([doNothing, doNothing]));
    await rm(failed.workspace!.path, { recursive: true, force: true });

    const resumed = await fixture.execute(new ScriptedHarness([]));

    expect(resumed.status).toBe("failed");
    expect(resumed.error?.message).toContain("The worktree of this run no longer exists");
  });

  it("records the run history as events", async () => {
    const fixture = await createFixture((repository) => projectConfig(repository, { setup: [], checks: ["true"], reviewer: undefined }));

    await fixture.execute(new ScriptedHarness([doNothing]));

    const lines = (await readFile(fixture.location.run.events, "utf8")).trim().split("\n");
    expect(lines.map((line) => (JSON.parse(line) as RunEvent).type)).toEqual([
      "run_started",
      "workspace_ready",
      "step_started",
      "step_finished",
      "step_started",
      "step_finished",
      "checkpoint",
      "run_finished",
    ]);
    expect(fixture.events.map((event) => event.type)).toEqual(lines.map((line) => (JSON.parse(line) as RunEvent).type));
  });
});
