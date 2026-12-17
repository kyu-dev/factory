import { FactoryError } from "../errors.ts";
import { writeJsonAtomic } from "../infra/fs.ts";
import { RunLock } from "./lock.ts";
import { appendRunEvent, readRunState, type RunLocation } from "./run-store.ts";
import type { RunState } from "./state.ts";

export const RUN_ID_VARIABLE = "FACTORY_RUN_ID";

export function assertNotInsideRun(env: NodeJS.ProcessEnv): void {
  const runId = env[RUN_ID_VARIABLE];
  if (runId !== undefined && runId !== "") {
    throw new FactoryError(
      "RECURSIVE_RUN",
      `Refusing to start a factory from inside Factory run ${runId}: agents of a factory cannot launch factories`,
    );
  }
}

export async function abandonRun(location: RunLocation, now: Date): Promise<RunState> {
  let lock: RunLock;
  try {
    lock = await RunLock.acquire(location.run);
  } catch (error) {
    if (error instanceof FactoryError && error.code === "RUN_LOCKED") {
      throw new FactoryError("RUN_LOCKED", `${error.message}; stop it first with \`factory stop ${location.run.id}\``, error.details);
    }
    throw error;
  }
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
