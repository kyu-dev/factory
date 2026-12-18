import { randomUUID } from "node:crypto";
import { copyFile } from "node:fs/promises";
import { AbortedError, errorMessage, FactoryError, throwIfAborted } from "../errors.ts";
import type { AgentStep, Factory, GateStep, Step } from "../factory/factory.ts";
import type { HarnessRegistry } from "../harness/harness.ts";
import { commitAll } from "../infra/git.ts";
import { executionDirectory, type ProjectPaths, type RunPaths } from "../project/paths.ts";
import type { RunEvent, RunEventListener } from "./events.ts";
import { withPendingFeedback } from "./feedback.ts";
import { checkpointCommitMessage } from "./identifiers.ts";
import { RUN_ID_VARIABLE } from "./lifecycle.ts";
import { RunLock } from "./lock.ts";
import { decideOnFailure } from "./policy.ts";
import { appendRunEvent, readRunState, RunStateStore } from "./run-store.ts";
import { isResumable, type AgentSession, type RunError, type RunState, type RunStatus, type Workspace } from "./state.ts";
import { executeAgentStep } from "./steps/agent-step.ts";
import { executeGateStep } from "./steps/gate-step.ts";
import { traceEnvironment } from "./trace-context.ts";
import type { StepOutcome } from "./steps/outcome.ts";
import { assertWorkspaceExists, materializeWorkspace, planWorkspace, runSetup } from "./workspace.ts";

export interface RunContext {
  factory: Factory;
  project: ProjectPaths;
  run: RunPaths;
  harnesses: HarnessRegistry;
  env: NodeJS.ProcessEnv;
  signal: AbortSignal;
  onEvent: RunEventListener;
  clock: () => Date;
}

class RunStopped extends Error {
  readonly stepId: string | null;

  constructor(message: string, stepId: string | null) {
    super(message);
    this.name = "RunStopped";
    this.stepId = stepId;
  }
}

export async function executeRun(context: RunContext): Promise<RunState> {
  const lock = await RunLock.acquire(context.run);
  try {
    const state = await readRunState(context.run);
    assertResumable(state);
    assertFlowCompatible(state, context.factory);
    await copyFile(context.project.factory, context.run.factorySnapshot);
    const store = new RunStateStore(context.run.state, state, context.clock);
    return await new RunExecutor(context, store).execute();
  } finally {
    await lock.release();
  }
}

export function assertResumable(state: RunState): void {
  if (!isResumable(state.status)) {
    throw new FactoryError("RUN_NOT_RESUMABLE", `Run ${state.id} is ${state.status} and cannot be resumed`);
  }
}

export function assertFlowCompatible(state: RunState, factory: Factory): void {
  if (state.cursor === null) {
    return;
  }
  const step = factory.flow[state.cursor.index];
  if (step?.id !== state.cursor.stepId) {
    const current = step === undefined ? "no step" : `step "${step.id}"`;
    throw new FactoryError(
      "FLOW_CHANGED",
      `The flow changed since run ${state.id} started: position ${state.cursor.index} held step "${state.cursor.stepId}" and now holds ${current}. Restore the flow in factory.yaml or abandon the run.`,
    );
  }
}

class RunExecutor {
  private readonly context: RunContext;
  private readonly store: RunStateStore;
  private currentStepId: string | null = null;

  constructor(context: RunContext, store: RunStateStore) {
    this.context = context;
    this.store = store;
  }

  async execute(): Promise<RunState> {
    const resumed = this.store.state.status !== "queued";
    await this.store.update(beginExecution);
    await this.emit({ type: "run_started", resumed, pid: process.pid });

    let status: RunStatus;
    let error: RunError | null = null;
    try {
      const workspace = await this.ensureWorkspace();
      await this.ensureSetup(workspace);
      await this.runFlow(workspace);
      status = "succeeded";
    } catch (caught) {
      if (caught instanceof AbortedError) {
        status = "interrupted";
      } else {
        status = "failed";
        const stepId = caught instanceof RunStopped ? caught.stepId : this.currentStepId;
        error = { message: errorMessage(caught), stepId };
      }
    }

    const finishedAt = this.context.clock().toISOString();
    await this.store.update((state) => ({ ...state, status, error, finishedAt }));
    await this.store.flush();
    await this.emit({ type: "run_finished", status, error: error?.message ?? null });
    return this.store.state;
  }

  private async ensureWorkspace(): Promise<Workspace> {
    const { factory, run, signal } = this.context;
    let workspace = this.store.state.workspace;
    if (workspace === null) {
      const planned = await planWorkspace(factory.project, run);
      await this.store.update((state) => ({ ...state, workspace: planned }));
      workspace = planned;
    }
    if (workspace.ready) {
      await assertWorkspaceExists(workspace);
      return workspace;
    }
    throwIfAborted(signal);
    const envFiles = await materializeWorkspace(factory.project, workspace);
    const ready = { ...workspace, ready: true };
    await this.store.update((state) => ({ ...state, workspace: ready }));
    await this.emit({
      type: "workspace_ready",
      path: ready.path,
      branch: ready.branch,
      baseCommit: ready.baseCommit,
      envFiles: envFiles.copied,
      skippedEnvFiles: envFiles.skipped,
    });
    return ready;
  }

  private async ensureSetup(workspace: Workspace): Promise<void> {
    if (this.store.state.setupCompleted) {
      return;
    }
    const { factory, run, signal } = this.context;
    if (factory.setup.length > 0) {
      throwIfAborted(signal);
      await this.emit({ type: "setup_started", commands: factory.setup });
      const result = await runSetup({
        commands: factory.setup,
        cwd: workspace.path,
        env: this.childEnvironment(workspace),
        signal,
        logPath: run.setupLog,
      });
      await this.emit({ type: "setup_finished", ok: result.ok, log: run.setupLog });
      if (!result.ok) {
        throw new RunStopped(result.message, null);
      }
    }
    await this.store.update((state) => ({ ...state, setupCompleted: true }));
  }

  private async runFlow(workspace: Workspace): Promise<void> {
    for (;;) {
      const { cursor } = this.store.state;
      if (cursor === null) {
        return;
      }
      throwIfAborted(this.context.signal);
      const step = this.context.factory.flow[cursor.index];
      if (step === undefined) {
        throw new FactoryError("FLOW_CHANGED", `The flow has no step at position ${cursor.index}`);
      }
      const outcome = await this.executeStep(step, workspace);
      if (outcome.kind === "passed") {
        await this.advance(step, workspace);
      } else {
        await this.handleFailure(step, outcome);
      }
    }
  }

  private async executeStep(step: Step, workspace: Workspace): Promise<StepOutcome> {
    const execution = this.store.state.executions + 1;
    const directory = executionDirectory(this.context.run, execution, step.id);
    await this.store.update((state) => ({ ...state, executions: execution }));
    await this.emit({ type: "step_started", stepId: step.id, kind: step.kind, execution, directory });

    this.currentStepId = step.id;
    const outcome =
      step.kind === "agent"
        ? await this.executeAgent(step, workspace, directory, execution)
        : await executeGateStep({
            step,
            cwd: workspace.path,
            directory,
            env: this.childEnvironment(workspace),
            signal: this.context.signal,
          });
    await this.store.flush();

    await this.emit({ type: "step_finished", stepId: step.id, outcome: outcome.kind, summary: outcome.summary });
    return outcome;
  }

  private async executeAgent(
    step: AgentStep,
    workspace: Workspace,
    directory: string,
    execution: number,
  ): Promise<StepOutcome> {
    const harness = this.context.harnesses.get(step.agent.harness);
    if (harness === undefined) {
      throw new FactoryError("HARNESS_UNAVAILABLE", `Harness "${step.agent.harness}" is not available`);
    }
    const agentName = step.agent.name;
    const session = await this.sessionFor(agentName);
    return executeAgentStep({
      step,
      harness,
      task: this.store.state.task,
      feedback: this.store.state.feedback,
      worktree: workspace.path,
      baseCommit: workspace.baseCommit,
      memoryDirectory: this.context.project.memory,
      directory,
      session,
      env: { ...this.childEnvironment(workspace), ...traceEnvironment(this.context.run.id, execution, agentName) },
      signal: this.context.signal,
      onSessionStarted: () =>
        this.store.schedule((state) => ({
          ...state,
          sessions: { ...state.sessions, [agentName]: { id: session.id, started: true } },
        })),
      onCommitMessage: (commitMessage) => this.store.update((state) => ({ ...state, commitMessage })),
    });
  }

  private async sessionFor(agentName: string): Promise<AgentSession> {
    const existing = this.store.state.sessions[agentName];
    if (existing !== undefined) {
      return existing;
    }
    const created = { id: randomUUID(), started: false };
    await this.store.update((state) => ({ ...state, sessions: { ...state.sessions, [agentName]: created } }));
    return created;
  }

  private async advance(step: Step, workspace: Workspace): Promise<void> {
    if (step.kind === "gate") {
      await this.checkpoint(step, workspace);
    }
    const next = this.context.factory.flow[step.index + 1];
    await this.store.update((state) => ({
      ...state,
      feedback: null,
      cursor: next === undefined ? null : { index: next.index, stepId: next.id },
    }));
  }

  private async checkpoint(step: GateStep, workspace: Workspace): Promise<void> {
    const message = checkpointCommitMessage({
      message: this.store.state.commitMessage,
      runId: this.context.run.id,
      stepId: step.id,
    });
    const commit = await commitAll(workspace.path, message);
    const checkpoint = commit === null ? null : { commit, stepId: step.id, createdAt: this.context.clock().toISOString() };
    await this.store.update((state) => ({
      ...state,
      commitMessage: null,
      checkpoints: checkpoint === null ? state.checkpoints : [...state.checkpoints, checkpoint],
    }));
    await this.emit({ type: "checkpoint", stepId: step.id, commit });
  }

  private async handleFailure(step: Step, outcome: Exclude<StepOutcome, { kind: "passed" }>): Promise<void> {
    const handled = this.store.state.failures[step.id] ?? 0;
    const decision = decideOnFailure(step, outcome.kind, handled);
    if (decision.action === "stop") {
      throw new RunStopped(`${decision.reason}. Last failure: ${outcome.summary}`, step.id);
    }
    const target = decision.action === "retry" ? step : this.context.factory.flow[decision.stepIndex];
    if (target === undefined || step.onFail === null) {
      throw new FactoryError("INTERNAL", `Invalid failure target for step "${step.id}"`);
    }
    const failures = handled + 1;
    const keepsPendingFeedback = decision.action === "retry" && outcome.kind === "errored";
    await this.store.update((state) => ({
      ...state,
      failures: { ...state.failures, [step.id]: failures },
      feedback: keepsPendingFeedback ? withPendingFeedback(state.feedback, outcome.feedback) : outcome.feedback,
      cursor: { index: target.index, stepId: target.id },
    }));
    await this.emit({
      type: "failure_handled",
      stepId: step.id,
      action: decision.action,
      target: target.id,
      failures,
      max: step.onFail.max,
    });
  }

  private childEnvironment(workspace: Workspace): NodeJS.ProcessEnv {
    return {
      ...this.context.env,
      [RUN_ID_VARIABLE]: this.context.run.id,
      FACTORY_PROJECT: this.context.project.id,
      FACTORY_WORKTREE: workspace.path,
    };
  }

  private async emit(event: RunEvent): Promise<void> {
    await appendRunEvent(this.context.run, event, this.context.clock());
    this.context.onEvent(event);
  }
}

function beginExecution(state: RunState): RunState {
  const failedStep = state.status === "failed" ? state.error?.stepId : null;
  const failures = failedStep ? { ...state.failures, [failedStep]: 0 } : state.failures;
  return { ...state, status: "running", error: null, finishedAt: null, failures };
}
