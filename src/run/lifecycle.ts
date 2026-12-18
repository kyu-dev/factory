import { FactoryError } from "../errors.ts";
import { writeJsonAtomic } from "../infra/fs.ts";
import { readProjectRepository } from "../project/projects.ts";
import { RunLock } from "./lock.ts";
import { appendRunEvent, readRunState, type RunLocation } from "./run-store.ts";
import { TERMINAL_STATUSES, type RunState } from "./state.ts";
import { removeWorkspace } from "./workspace.ts";

export const RUN_ID_VARIABLE = "FACTORY_RUN_ID";

export function assertNotInsideRun(env: NodeJS.ProcessEnv): void {
  const runId = env[RUN_ID_VARIABLE];
  if (runId !== undefined && runId !== "") {
    throw new FactoryError(
      "RECURSIVE_RUN",
      `Refusing to start a run from inside run ${runId}: agents of a factory cannot launch factories`,
    );
  }
}

export async function abandonRun(location: RunLocation, now: Date): Promise<RunState> {
  const lock = await acquireIdleRunLock(location);
  try {
    const state = await readRunState(location.run);
    if (state.status === "succeeded") {
      throw new FactoryError("RUN_NOT_RESUMABLE", `Run ${state.id} already succeeded and cannot be abandoned`);
    }
    if (state.status === "abandoned") {
      return state;
    }
    const timestamp = now.toISOString();
    const abandoned: RunState = { ...state, status: "abandoned", finishedAt: timestamp, updatedAt: timestamp };
    await writeJsonAtomic(location.run.state, abandoned);
    await appendRunEvent(location.run, { type: "run_finished", status: "abandoned", error: null }, now);
    return abandoned;
  } finally {
    await lock.release();
  }
}

export async function cleanRun(location: RunLocation, now: Date): Promise<RunState> {
  const lock = await acquireIdleRunLock(location);
  try {
    const state = await readRunState(location.run);
    if (!TERMINAL_STATUSES.has(state.status)) {
      throw new FactoryError(
        "RUN_NOT_FINISHED",
        `Run ${state.id} is ${state.status}: resume it, or abandon it with \`factory abandon ${state.id}\`, before cleaning it`,
      );
    }
    if (state.workspace === null || state.cleanedAt !== null) {
      return state;
    }
    await removeWorkspace(await readProjectRepository(location.project), state.workspace);
    const cleaned: RunState = { ...state, cleanedAt: now.toISOString(), updatedAt: now.toISOString() };
    await writeJsonAtomic(location.run.state, cleaned);
    return cleaned;
  } finally {
    await lock.release();
  }
}

async function acquireIdleRunLock(location: RunLocation): Promise<RunLock> {
  try {
    return await RunLock.acquire(location.run);
  } catch (error) {
    if (error instanceof FactoryError && error.code === "RUN_LOCKED") {
      throw new FactoryError("RUN_LOCKED", `${error.message}; stop it first with \`factory stop ${location.run.id}\``, error.details);
    }
    throw error;
  }
}
