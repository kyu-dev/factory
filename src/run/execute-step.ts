import path from "node:path";
import { ClaudeCodeHarness } from "../harness/claude-code.js";
import type { Harness } from "../harness/harness.js";
import { PiHarness } from "../harness/pi.js";
import type { FactoryConfig, HarnessName } from "../project/config.js";
import { iterationDirectory, type ProjectPaths, type RunPaths } from "../project/paths.js";
import type { AgentRun } from "../steps/agent.js";
import { commitMessageFile, runCoder } from "../steps/coder.js";
import { commit } from "../steps/commit.js";
import { runGates } from "../steps/gate.js";
import { runReviewer } from "../steps/reviewer.js";
import { runSetup } from "../steps/setup.js";
import type { AgentName, RunStore } from "./state.js";
import type { StepOutcome } from "./transitions.js";

const harnesses: Record<HarnessName, Harness> = {
  "claude-code": new ClaudeCodeHarness(),
  pi: new PiHarness(),
};

export interface RunContext {
  project: ProjectPaths;
  config: FactoryConfig;
  paths: RunPaths;
  store: RunStore;
  signal: AbortSignal;
}

export async function executeStep(context: RunContext): Promise<StepOutcome> {
  const { config, paths, store, signal } = context;
  const { step, iteration, feedback } = store.state;
  const directory = iterationDirectory(paths, iteration);

  switch (step) {
    case "setup": {
      const setup = await runSetup({
        repo: config.project,
        worktreePath: paths.worktree,
        branch: paths.branch,
      });
      return { kind: "setupDone", baseCommit: setup.baseCommit };
    }
    case "coder": {
      const coding = await runCoder(agentRun(context, "coder", directory), feedback);
      return coding.ok ? { kind: "coded" } : { kind: "failed", error: `coder: ${coding.error}` };
    }
    case "gates": {
      const gatesLog = path.join(directory, "gates.log");
      const gates = await runGates(config.gates, paths.worktree, gatesLog, signal);
      return gates.ok ? { kind: "gatesPassed" } : { kind: "gatesFailed", feedback: gates.feedback };
    }
    case "commit":
      return {
        kind: "committed",
        commit: await commit(paths.worktree, commitMessageFile(directory)),
      };
    case "reviewer": {
      const review = await runReviewer(agentRun(context, "reviewer", directory));
      if (review.kind === "error") return { kind: "failed", error: `reviewer: ${review.error}` };
      return review.kind === "accepted"
        ? { kind: "accepted" }
        : { kind: "rejected", feedback: review.feedback };
    }
  }
}

function agentRun(context: RunContext, agent: AgentName, directory: string): AgentRun {
  const { config, paths, project, store, signal } = context;
  const { baseCommit, task, sessions } = store.state;
  if (baseCommit === null) throw new Error("The run has no base commit: setup did not finish");
  return {
    harness: harnesses[config[agent].harness],
    model: config[agent].model,
    task,
    worktree: paths.worktree,
    baseCommit,
    memoryDirectory: project.memory,
    directory,
    sessionId: sessions[agent].id,
    isSessionStarted: () => store.state.sessions[agent].started,
    onSessionStarted: () => void store.markSessionStarted(agent),
    signal,
  };
}
