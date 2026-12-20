import { mkdir } from "node:fs/promises";
import { FactoryError, isNodeError } from "../errors.ts";
import type { Pipeline } from "./pipeline.ts";
import {
  appendJsonLine,
  listDirectoryNames,
  parseJsonOrUndefined,
  pathExists,
  readJsonFile,
  readTextIfExists,
  writeJsonAtomic,
} from "../infra/fs.ts";
import { projectPaths, projectsDirectory, runPaths, type ProjectPaths, type RunPaths } from "../project/paths.ts";
import type { RecordedRunEvent, RunEvent } from "./events.ts";
import { generateRunId } from "./identifiers.ts";
import { runStateSchema, type RunState } from "./state.ts";

export interface RunLocation {
  project: ProjectPaths;
  run: RunPaths;
}

export async function createRun(project: ProjectPaths, pipeline: Pipeline, task: string, now: Date): Promise<RunLocation> {
  const firstStep = pipeline.steps[0];
  if (firstStep === undefined) {
    throw new FactoryError("INVALID_CONFIG", "The pipeline has no steps");
  }
  await mkdir(project.runs, { recursive: true });
  const run = await reserveRunDirectory(project, now);
  const timestamp = now.toISOString();
  const state: RunState = {
    version: 1,
    id: run.id,
    project: project.id,
    task,
    status: "queued",
    createdAt: timestamp,
    updatedAt: timestamp,
    finishedAt: null,
    workspace: null,
    setupCompleted: false,
    cursor: { index: 0, stepId: firstStep.id },
    executions: 0,
    failures: {},
    feedback: null,
    commitMessage: null,
    cleanedAt: null,
    sessions: {},
    checkpoints: [],
    error: null,
  };
  await writeJsonAtomic(run.state, state);
  return { project, run };
}

async function reserveRunDirectory(project: ProjectPaths, now: Date): Promise<RunPaths> {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const run = runPaths(project, generateRunId(now));
    try {
      await mkdir(run.root);
      return run;
    } catch (error) {
      if (!isNodeError(error, "EEXIST")) {
        throw error;
      }
    }
  }
  throw new FactoryError("INTERNAL", "Could not allocate a unique run id");
}

export function readRunState(run: RunPaths): Promise<RunState> {
  return readJsonFile(run.state, runStateSchema);
}

export async function appendRunEvent(run: RunPaths, event: RunEvent, at: Date): Promise<void> {
  await appendJsonLine(run.events, { at: at.toISOString(), ...event });
}

export async function readRunEvents(run: RunPaths): Promise<RecordedRunEvent[]> {
  const content = await readTextIfExists(run.events);
  const events = (content ?? "").split("\n").map(parseJsonOrUndefined);
  return events.filter((event) => event !== undefined) as RecordedRunEvent[];
}

export async function findRun(home: string, runId: string): Promise<RunLocation> {
  for (const projectId of await listDirectoryNames(projectsDirectory(home))) {
    const project = projectPaths(home, projectId);
    const run = runPaths(project, runId);
    if (await pathExists(run.state)) {
      return { project, run };
    }
  }
  throw new FactoryError("RUN_NOT_FOUND", `No run with id ${runId}`);
}

export interface UnreadableRun {
  project: string;
  run: string;
  message: string;
}

export interface RunListing {
  states: RunState[];
  unreadable: UnreadableRun[];
}

export async function listRunStates(project: ProjectPaths): Promise<RunListing> {
  const states: RunState[] = [];
  const unreadable: UnreadableRun[] = [];
  for (const runId of await listDirectoryNames(project.runs)) {
    const run = runPaths(project, runId);
    if (!(await pathExists(run.state))) {
      continue;
    }
    try {
      states.push(await readRunState(run));
    } catch (error) {
      if (!(error instanceof FactoryError)) {
        throw error;
      }
      unreadable.push({ project: project.id, run: runId, message: error.message });
    }
  }
  return {
    states: states.toSorted((left, right) => right.createdAt.localeCompare(left.createdAt)),
    unreadable,
  };
}

export class RunStateStore {
  private current: RunState;
  private readonly path: string;
  private readonly clock: () => Date;
  private pending: Promise<void> = Promise.resolve();
  private failure: unknown = null;

  constructor(path: string, initial: RunState, clock: () => Date) {
    this.path = path;
    this.current = initial;
    this.clock = clock;
  }

  get state(): RunState {
    return this.current;
  }

  update(change: (state: RunState) => RunState): Promise<void> {
    this.current = { ...change(this.current), updatedAt: this.clock().toISOString() };
    const snapshot = this.current;
    const write = this.pending.then(() => writeJsonAtomic(this.path, snapshot));
    this.pending = write.catch((error: unknown) => {
      this.failure ??= error;
    });
    return write;
  }

  schedule(change: (state: RunState) => RunState): void {
    this.update(change).catch(() => undefined);
  }

  async flush(): Promise<void> {
    await this.pending;
    if (this.failure !== null) {
      throw this.failure;
    }
  }
}
