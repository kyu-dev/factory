import { type FactoryConfig, loadFactoryConfig } from "./project/config.js";
import type { ProjectPaths } from "./project/paths.js";
import { executeStep } from "./run/execute-step.js";
import { RunLock } from "./run/lock.js";
import { createRun, type Run, type RunState, RunStore, readRun } from "./run/state.js";
import { isResumable, nextState, restarted, stopped } from "./run/transitions.js";

export interface RunOptions {
  signal: AbortSignal;
  onStateChange?: ((state: RunState) => void) | undefined;
}

export async function prepareRun(project: ProjectPaths, task: string): Promise<RunState> {
  await loadFactoryConfig(project);
  const run = await createRun(project, task);
  return run.state;
}

export async function startRun(
  project: ProjectPaths,
  task: string,
  options: RunOptions,
): Promise<RunState> {
  const config = await loadFactoryConfig(project);
  const run = await createRun(project, task);
  return runFactory(project, config, run, options);
}

export async function resumeRun(
  project: ProjectPaths,
  runId: string,
  options: RunOptions,
): Promise<RunState> {
  const config = await loadFactoryConfig(project);
  const run = await readRun(project, runId);
  if (!isResumable(run.state)) throw new Error(`Run ${runId} already succeeded`);
  return runFactory(project, config, run, options);
}

async function runFactory(
  project: ProjectPaths,
  config: FactoryConfig,
  run: Run,
  { signal, onStateChange }: RunOptions,
): Promise<RunState> {
  const lock = await RunLock.acquire(run.paths.lock);
  const store = new RunStore(run);
  const update = async (change: Partial<RunState>) => {
    await store.update(change);
    onStateChange?.(store.state);
  };
  try {
    await update(restarted());
    while (store.state.status === "running") {
      signal.throwIfAborted();
      const outcome = await executeStep({ project, config, paths: run.paths, store, signal });
      signal.throwIfAborted();
      await update(nextState(store.state, outcome, config.maxIterations));
    }
  } catch (error) {
    await update(stopped(error, signal.aborted));
  } finally {
    await lock.release();
  }
  return store.state;
}
