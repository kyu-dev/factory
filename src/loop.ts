import path from "node:path";
import { ClaudeCodeHarness } from "./harness/claude-code.js";
import type { Harness } from "./harness/harness.js";
import { PiHarness } from "./harness/pi.js";
import { type FactoryConfig, type HarnessName, loadFactoryConfig } from "./project/config.js";
import { iterationDirectory, type ProjectPaths } from "./project/paths.js";
import { RunLock } from "./run/lock.js";
import {
  type AgentName,
  createRun,
  type Run,
  type RunState,
  RunStore,
  readRun,
  sendBack,
} from "./run/state.js";
import type { AgentRun } from "./steps/agent.js";
import { commitMessageFile, runCoder } from "./steps/coder.js";
import { commit } from "./steps/commit.js";
import { runGates } from "./steps/gate.js";
import { runReviewer } from "./steps/reviewer.js";
import { runSetup } from "./steps/setup.js";

const harnesses: Record<HarnessName, Harness> = {
  "claude-code": new ClaudeCodeHarness(),
  pi: new PiHarness(),
};

export async function startRun(
  project: ProjectPaths,
  task: string,
  signal: AbortSignal,
): Promise<RunState> {
  const config = await loadFactoryConfig(project);
  const run = await createRun(project, task);
  return runFactory(project, config, run, signal);
}

export async function resumeRun(
  project: ProjectPaths,
  runId: string,
  signal: AbortSignal,
): Promise<RunState> {
  const config = await loadFactoryConfig(project);
  const run = await readRun(project, runId);
  if (run.state.status === "succeeded") throw new Error(`Run ${runId} already succeeded`);
  return runFactory(project, config, run, signal);
}

async function runFactory(
  project: ProjectPaths,
  config: FactoryConfig,
  run: Run,
  signal: AbortSignal,
): Promise<RunState> {
  const lock = await RunLock.acquire(run.paths.lock);
  const store = new RunStore(run);
  try {
    await store.update({ status: "running", error: null });
    while (store.state.status === "running") {
      signal.throwIfAborted();
      const { step, iteration, feedback } = store.state;
      const directory = iterationDirectory(run.paths, iteration);
      const worktree = run.paths.worktree;

      if (step === "setup") {
        const { baseCommit } = await runSetup({
          repo: config.project,
          worktreePath: worktree,
          branch: run.paths.branch,
        });
        await store.update({ step: "coder", baseCommit });
      } else if (step === "coder") {
        const coding = await runCoder(agentRun("coder", directory), feedback);
        if (!coding.ok) throw new Error(`coder failed: ${coding.error}`);
        await store.update({ step: "gates", feedback: null });
      } else if (step === "gates") {
        const gates = await runGates(
          config.gates,
          worktree,
          path.join(directory, "gates.log"),
          signal,
        );
        if (!gates.ok) {
          await store.update(sendBack(store.state, gates.feedback, config.maxIterations));
          continue;
        }
        const commitId = await commit(worktree, commitMessageFile(directory));
        await store.update({ step: "reviewer", lastCommit: commitId ?? store.state.lastCommit });
      } else {
        const review = await runReviewer(agentRun("reviewer", directory));
        signal.throwIfAborted();
        if (review.kind === "error") throw new Error(review.error);
        await store.update(
          review.kind === "accepted"
            ? { status: "succeeded" }
            : sendBack(store.state, review.feedback, config.maxIterations),
        );
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await store.update({ status: signal.aborted ? "interrupted" : "failed", error: message });
  } finally {
    await lock.release();
  }
  return store.state;

  function agentRun(agent: AgentName, directory: string): AgentRun {
    const settings = config[agent];
    const baseCommit = store.state.baseCommit;
    if (baseCommit === null) throw new Error("The run has no base commit: setup did not finish");
    return {
      harness: harnesses[settings.harness],
      model: settings.model,
      task: store.state.task,
      worktree: run.paths.worktree,
      baseCommit,
      memoryDirectory: project.memory,
      directory,
      sessionId: store.state.sessions[agent].id,
      isSessionStarted: () => store.state.sessions[agent].started,
      onSessionStarted: () => void store.markSessionStarted(agent),
      signal,
    };
  }
}
