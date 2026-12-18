import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AbortedError } from "../../src/errors.ts";
import { parseFactory } from "../../src/factory/parse.ts";
import type { Harness, HarnessInvocation, HarnessName, HarnessResult } from "../../src/harness/harness.ts";
import { projectPaths } from "../../src/project/paths.ts";
import type { RunEvent } from "../../src/run/events.ts";
import { executeRun } from "../../src/run/executor.ts";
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
  execute: (harness: Harness, signal?: AbortSignal) => ReturnType<typeof executeRun>;
  rewriteFactory: (source: string) => Promise<void>;
}

async function createFixture(factorySource: (repository: string) => string, files: Record<string, string> = {}): Promise<Fixture> {
  const repository = await createRepository(files);
  const project = projectPaths(temporaryDirectory(), "demo");
  let source = factorySource(repository);
  await writeFiles(project.root, { "factory.yaml": source });
  const loadFactory = () => {
    const parsed = parseFactory(source);
    if (parsed.factory === null) {
      throw new Error(JSON.stringify(parsed.errors));
    }
    return parsed.factory;
  };
  const location = await createRun(project, loadFactory(), "Add the feature", new Date());
  const events: RunEvent[] = [];

  return {
    location,
    repository,
    events,
    execute: (harness, signal = new AbortController().signal) =>
      executeRun({
        factory: loadFactory(),
        project,
        run: location.run,
        harnesses: new Map([[harness.name, harness]]),
        env: { PATH: process.env["PATH"] ?? "" },
        signal,
        onEvent: (event) => events.push(event),
        clock: () => new Date(),
      }),
    rewriteFactory: async (next) => {
      source = next;
      await writeFiles(project.root, { "factory.yaml": next });
    },
  };
}

const FULL_FACTORY = (repository: string) => `project: ${repository}
setup:
  - touch installed.marker
agents:
  coder:
    harness: claude-code
    prompt: "Implement {{task}}"
  reviewer:
    harness: claude-code
    prompt: "Review {{task}}"
    verdict: true
flow:
  - agent: coder
    on_fail: retry
  - gate:
      - test -f feature.txt
      - test -n "$FACTORY_RUN_ID" && test -f installed.marker
    on_fail: coder
  - agent: reviewer
    on_fail: coder
`;

const REPOSITORY_FILES = {
  ".gitignore": "*.marker\n.env*\nnode_modules/\n",
  ".env": "SECRET=root\n",
  "apps/web/.env.local": "SECRET=web\n",
  "node_modules/pkg/.env": "SECRET=dependency\n",
};

describe("executeRun", () => {
  it("loops through gates and judges until the work is accepted", async () => {
    const fixture = await createFixture(FULL_FACTORY, REPOSITORY_FILES);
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
    expect(state.failures).toEqual({ gate: 1, reviewer: 1 });
    expect(state.checkpoints).toHaveLength(2);
    expect(harness.calls.map((call) => call.agent)).toEqual(["coder", "coder", "reviewer", "coder", "reviewer"]);

    const [first, second, review, third, secondReview] = harness.calls;
    expect(first?.prompt).toContain("Implement Add the feature");
    expect(first?.prompt).not.toContain("## Feedback");
    expect(second?.prompt).toContain('Gate "gate" failed: 1 of 2 command(s) did not pass.');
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
    expect(git(worktree, "log", "--format=%s", `${state.workspace!.baseCommit}..HEAD`).split("\n")).toEqual([
      "factory: checkpoint",
      "factory: checkpoint",
    ]);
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

  it("commits with the message written by the agents", async () => {
    const fixture = await createFixture(
      (repository) => `project: ${repository}
agents:
  coder: { harness: claude-code, prompt: code }
flow:
  - agent: coder
  - gate: ["true"]
  - agent: coder
  - gate: ["true"]
  - agent: coder
  - gate: ["true"]
`,
    );
    const harness = new ScriptedHarness([
      writeChanges({ "feature.txt": "x" }, "\nfeat: add the feature\n\nWith a body.\n\n"),
      writeChanges({ "other.txt": "y" }),
      writeChanges({}, "chore: nothing to commit"),
    ]);

    const state = await fixture.execute(harness);

    expect(state.status).toBe("succeeded");
    expect(state.commitMessage).toBeNull();
    const messages = state.checkpoints.map((checkpoint) => git(state.workspace!.path, "log", "-1", "--format=%B", checkpoint.commit));
    expect(messages).toEqual([
      `feat: add the feature\n\nWith a body.\n\nFactory-Run: ${state.id}\nFactory-Step: gate`,
      `factory: checkpoint\n\nFactory-Run: ${state.id}\nFactory-Step: gate-2`,
    ]);
  });

  it("loads a state.json written before commit messages existed", async () => {
    const fixture = await createFixture((repository) => `project: ${repository}\nflow:\n  - gate: ["true"]\n`);
    const legacy = JSON.parse(await readFile(fixture.location.run.state, "utf8")) as Record<string, unknown>;
    delete legacy["commitMessage"];
    await writeFile(fixture.location.run.state, JSON.stringify(legacy));

    expect((await readRunState(fixture.location.run)).commitMessage).toBeNull();
    await expect(fixture.execute(new ScriptedHarness([]))).resolves.toMatchObject({ status: "succeeded" });
  });

  it("asks a judge once to repair a missing verdict", async () => {
    const fixture = await createFixture(
      (repository) => `project: ${repository}
agents:
  reviewer: { harness: claude-code, prompt: review, verdict: true }
flow:
  - gate: ["true"]
  - agent: reviewer
`,
    );
    const harness = new ScriptedHarness([doNothing, writeVerdict({ pass: true })]);

    const state = await fixture.execute(harness);

    expect(state.status).toBe("succeeded");
    expect(harness.calls[1]?.prompt).toContain("The factory could not read your verdict from");
    expect(harness.calls[1]?.prompt).toContain("the file does not exist");
    expect(harness.calls[1]?.resume).toBe(true);
  });

  it("stops the run when a judge never writes a valid verdict", async () => {
    const fixture = await createFixture(
      (repository) => `project: ${repository}
agents:
  coder: { harness: claude-code, prompt: code }
  reviewer: { harness: claude-code, prompt: review, verdict: true }
flow:
  - agent: coder
  - gate: ["true"]
  - agent: reviewer
    on_fail: coder
`,
    );
    const harness = new ScriptedHarness([doNothing, doNothing, writeVerdict({ pass: false, findings: [] })]);

    const state = await fixture.execute(harness);

    expect(state.status).toBe("failed");
    expect(state.cursor?.stepId).toBe("reviewer");
    expect(state.error?.stepId).toBe("reviewer");
    expect(state.error?.message).toContain("errors are retried only with on_fail: retry");
    expect(state.error?.message).toContain("must list at least one finding when pass is false");
  });

  it("retries a harness error with the error as feedback", async () => {
    const fixture = await createFixture(
      (repository) => `project: ${repository}
agents:
  coder: { harness: claude-code, prompt: code }
flow:
  - agent: coder
    on_fail: retry
    max: 1
  - gate: [test -f feature.txt]
`,
    );
    const harness = new ScriptedHarness([() => ({ ok: false, error: "overloaded" }), writeInWorktree("feature.txt", "x")]);

    const state = await fixture.execute(harness);

    expect(state.status).toBe("succeeded");
    expect(state.failures).toEqual({ coder: 1 });
    expect(harness.calls[1]?.prompt).toContain('Step "coder" ended with an error:\nclaude-code failed: overloaded');
  });

  it("stops a gate command that runs past its timeout and sends it back as feedback", async () => {
    const fixture = await createFixture(
      (repository) => `project: ${repository}
agents:
  coder: { harness: claude-code, prompt: code }
flow:
  - agent: coder
  - gate: ["test -f feature.txt || sleep 30"]
    timeout: 1s
    on_fail: coder
`,
    );
    const harness = new ScriptedHarness([doNothing, writeInWorktree("feature.txt", "x")]);

    const state = await fixture.execute(harness);

    expect(state.status).toBe("succeeded");
    expect(harness.calls[1]?.prompt).toContain("`test -f feature.txt || sleep 30` failed (timed out after 1s)");
  });

  it("keeps the pending feedback when it retries a harness error", async () => {
    const fixture = await createFixture(
      (repository) => `project: ${repository}
agents:
  coder: { harness: claude-code, prompt: code }
flow:
  - agent: coder
    on_fail: retry
  - gate: [test -f feature.txt]
    on_fail: coder
`,
    );
    const harness = new ScriptedHarness([
      doNothing,
      () => ({ ok: false, error: "overloaded" }),
      writeInWorktree("feature.txt", "x"),
    ]);

    const state = await fixture.execute(harness);

    expect(state.status).toBe("succeeded");
    const retried = harness.calls[2]?.prompt ?? "";
    expect(retried).toContain('Gate "gate" failed: 1 of 1 command(s) did not pass.');
    expect(retried).toContain('Step "coder" ended with an error:\nclaude-code failed: overloaded');
  });

  it("fails after max failures and grants a fresh budget on resume", async () => {
    const fixture = await createFixture(
      (repository) => `project: ${repository}
agents:
  coder: { harness: claude-code, prompt: code }
flow:
  - agent: coder
  - gate: [test -f feature.txt]
    on_fail: coder
    max: 1
`,
    );

    const failed = await fixture.execute(new ScriptedHarness([doNothing, doNothing]));
    expect(failed.status).toBe("failed");
    expect(failed.cursor?.stepId).toBe("gate");
    expect(failed.error?.message).toContain('step "gate" failed again after its on_fail policy was used 1 time(s) (max: 1)');

    const resumed = await fixture.execute(new ScriptedHarness([writeInWorktree("feature.txt", "x")]));
    expect(resumed.status).toBe("succeeded");
    expect(resumed.failures).toEqual({ gate: 1 });
    expect(resumed.checkpoints).toHaveLength(1);
  });

  it("marks an aborted run as interrupted and resumes the same step and session", async () => {
    const fixture = await createFixture(
      (repository) => `project: ${repository}
agents:
  coder: { harness: claude-code, prompt: code }
flow:
  - agent: coder
  - gate: [test -f feature.txt]
`,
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

  it("stops before the flow when setup fails and reruns setup on resume", async () => {
    const fixture = await createFixture(
      (repository) => `project: ${repository}
setup:
  - test -f ready.marker
flow:
  - gate: ["true"]
`,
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
    const resumed = await fixture.execute(new ScriptedHarness([]));
    expect(resumed.status).toBe("succeeded");
    expect(resumed.checkpoints).toEqual([]);
  });

  it("refuses to resume when the flow changed under the run", async () => {
    const fixture = await createFixture((repository) => `project: ${repository}\nflow:\n  - gate: ["false"]\n`);
    await fixture.execute(new ScriptedHarness([]));

    await fixture.rewriteFactory(`project: ${fixture.repository}\nflow:\n  - gate: ["true"]\n  - gate: ["true"]\n`);
    expect((await readRunState(fixture.location.run)).cursor).toEqual({ index: 0, stepId: "gate" });
    await expect(fixture.execute(new ScriptedHarness([]))).resolves.toMatchObject({ status: "succeeded" });

    const other = await createFixture((repository) => `project: ${repository}\nflow:\n  - gate: ["false"]\n`);
    await other.execute(new ScriptedHarness([]));
    await other.rewriteFactory(`project: ${other.repository}\nagents:\n  a: { harness: claude-code, prompt: x }\nflow:\n  - agent: a\n`);
    await expect(other.execute(new ScriptedHarness([]))).rejects.toMatchObject({ code: "FLOW_CHANGED" });
  });

  it("refuses a second concurrent execution of the same run", async () => {
    const fixture = await createFixture(
      (repository) => `project: ${repository}
agents:
  coder: { harness: claude-code, prompt: code }
flow:
  - agent: coder
`,
    );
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
    const fixture = await createFixture((repository) => `project: ${repository}\nflow:\n  - gate: ["false"]\n`);
    const failed = await fixture.execute(new ScriptedHarness([]));
    await rm(failed.workspace!.path, { recursive: true, force: true });

    const resumed = await fixture.execute(new ScriptedHarness([]));

    expect(resumed.status).toBe("failed");
    expect(resumed.error?.message).toContain("The worktree of this run no longer exists");
  });

  it("records the run history as events", async () => {
    const fixture = await createFixture((repository) => `project: ${repository}\nflow:\n  - gate: ["true"]\n`);

    await fixture.execute(new ScriptedHarness([]));

    const lines = (await readFile(fixture.location.run.events, "utf8")).trim().split("\n");
    expect(lines.map((line) => (JSON.parse(line) as RunEvent).type)).toEqual([
      "run_started",
      "workspace_ready",
      "step_started",
      "step_finished",
      "checkpoint",
      "run_finished",
    ]);
    expect(fixture.events.map((event) => event.type)).toEqual(lines.map((line) => (JSON.parse(line) as RunEvent).type));
  });
});
