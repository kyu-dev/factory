import { open } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { spawnDetached } from "../infra/process.js";
import type { RunOptions } from "../loop.js";
import { type ProjectPaths, runPaths } from "../project/paths.js";
import { readLockHolder } from "../run/lock.js";
import { type RunState, readRun } from "../run/state.js";
import { renderProgress } from "./render.js";

const SHUTDOWN_SIGNALS: readonly NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];
const START_TIMEOUT_MS = 10_000;
const STOP_TIMEOUT_MS = 30_000;
const POLL_INTERVAL_MS = 100;

export async function runUntilShutdown(
  execute: (options: RunOptions) => Promise<RunState>,
): Promise<RunState> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  for (const signal of SHUTDOWN_SIGNALS) process.on(signal, abort);
  try {
    return await execute({
      signal: controller.signal,
      onStateChange: (state) => process.stderr.write(`${renderProgress(state)}\n`),
    });
  } finally {
    for (const signal of SHUTDOWN_SIGNALS) process.off(signal, abort);
  }
}

export async function launchInBackground(
  project: ProjectPaths,
  runId: string,
  entryPoint: string,
): Promise<RunState> {
  const paths = runPaths(project, runId);
  const log = await open(paths.processLog, "a");
  const args = [entryPoint, "resume", runId, "--project", project.id];
  const child = spawnDetached(process.execPath, args, { cwd: project.root, logFd: log.fd });
  await log.close();
  child.unref();

  let exited = false;
  child.once("exit", () => {
    exited = true;
  });
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (!exited && Date.now() < deadline) {
    if ((await readLockHolder(paths.lock)) === child.pid) break;
    await sleep(POLL_INTERVAL_MS);
  }
  const { state } = await readRun(project, runId);
  const started = (await readLockHolder(paths.lock)) !== null || state.status !== "running";
  if (!started) throw new Error(`The background run did not start: see ${paths.processLog}`);
  return state;
}

export async function stopRun(project: ProjectPaths, runId: string): Promise<RunState> {
  const { lock } = runPaths(project, runId);
  const pid = await readLockHolder(lock);
  if (pid === null) throw new Error(`Run ${runId} is not running`);
  process.kill(pid, "SIGTERM");
  const deadline = Date.now() + STOP_TIMEOUT_MS;
  while ((await readLockHolder(lock)) !== null) {
    if (Date.now() >= deadline) throw new Error(`Run ${runId} is still running (pid ${pid})`);
    await sleep(POLL_INTERVAL_MS);
  }
  return (await readRun(project, runId)).state;
}
