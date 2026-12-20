import { open } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { FactoryError } from "../errors.ts";
import type { Pipeline } from "../run/pipeline.ts";
import { spawnDetached } from "../infra/process.ts";
import { executeRun } from "../run/executor.ts";
import { readLiveLockOwner } from "../run/lock.ts";
import type { RunLocation } from "../run/run-store.ts";
import type { RunState } from "../run/state.ts";
import type { CommandContext } from "./context.ts";
import { ExitCode } from "./exit-codes.ts";
import { renderEvent } from "./render.ts";

const SHUTDOWN_SIGNALS: readonly NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];
const START_TIMEOUT_MS = 30_000;
const START_POLL_INTERVAL_MS = 50;
const LOG_TAIL_BYTES = 4 * 1024;
const RUN_OUTCOME_EXIT_CODES: ReadonlySet<number> = new Set([
  ExitCode.success,
  ExitCode.runFailed,
  ExitCode.interrupted,
]);

export async function runInForeground(context: CommandContext, location: RunLocation, pipeline: Pipeline): Promise<RunState> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  for (const signal of SHUTDOWN_SIGNALS) {
    process.on(signal, abort);
  }
  try {
    return await executeRun({
      pipeline,
      project: location.project,
      run: location.run,
      harnesses: context.harnesses,
      env: context.env,
      signal: controller.signal,
      onEvent: (event) => context.output.progress(`${context.clock().toISOString()} ${renderEvent(event)}`),
      clock: context.clock,
    });
  } finally {
    for (const signal of SHUTDOWN_SIGNALS) {
      process.off(signal, abort);
    }
  }
}

export async function launchDetached(context: CommandContext, location: RunLocation): Promise<void> {
  const log = await open(location.run.processLog, "a");
  let child: DetachedChild;
  try {
    child = spawnDetached(
      process.execPath,
      [...process.execArgv, context.entryPoint, "resume", location.run.id],
      location.project.root,
      { ...context.env, FACTORY_HOME: context.home },
      log.fd,
    );
  } finally {
    await log.close();
  }

  try {
    await waitForStart(child, location);
  } finally {
    child.unref();
  }
}

interface ChildExit {
  code: number | null;
  error: Error | null;
}

type DetachedChild = ReturnType<typeof spawnDetached>;

async function waitForStart(child: DetachedChild, location: RunLocation): Promise<void> {
  const observed: { exit: ChildExit | null } = { exit: null };
  child.once("exit", (code) => {
    observed.exit = { code, error: null };
  });
  child.once("error", (error) => {
    observed.exit = { code: null, error };
  });

  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const owner = await readLiveLockOwner(location.run);
    if (owner !== null && owner.pid === child.pid) {
      return;
    }
    const exited = observed.exit;
    if (exited !== null) {
      if (exited.code !== null && RUN_OUTCOME_EXIT_CODES.has(exited.code)) {
        return;
      }
      const reason = exited.error?.message ?? `exit code ${exited.code}`;
      throw new FactoryError(
        "DETACH_FAILED",
        `The background run process stopped before starting (${reason}):\n${await readTail(location.run.processLog)}`,
      );
    }
    await sleep(START_POLL_INTERVAL_MS);
  }
  throw new FactoryError(
    "DETACH_FAILED",
    `The background run process did not start within ${START_TIMEOUT_MS / 1000}s; see ${location.run.processLog}`,
  );
}

async function readTail(path: string): Promise<string> {
  const handle = await open(path, "r");
  try {
    const { size } = await handle.stat();
    const length = Math.min(size, LOG_TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, size - length);
    return buffer.toString("utf8").trim();
  } finally {
    await handle.close();
  }
}
