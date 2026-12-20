import { randomBytes, randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { z } from "zod";
import { listDirectories, readJsonFile, writeJsonAtomic } from "../infra/fs.js";
import { type ProjectPaths, type RunPaths, runPaths } from "../project/paths.js";

const MAX_RUN_ID_ATTEMPTS = 10;

const sessionSchema = z.strictObject({
  id: z.uuid(),
  started: z.boolean(),
});

const stepSchema = z.enum(["setup", "coder", "gates", "commit", "reviewer"]);

const stepRecordSchema = z.strictObject({
  iteration: z.int().positive(),
  step: stepSchema,
  startedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
  outcome: z
    .enum([
      "setupDone",
      "coded",
      "gatesPassed",
      "gatesFailed",
      "committed",
      "accepted",
      "rejected",
      "failed",
      "interrupted",
    ])
    .nullable(),
  harness: z.string().nullable(),
  model: z.string().nullable(),
  summary: z.string().nullable(),
});

export const runStateSchema = z.strictObject({
  id: z.string(),
  task: z.string(),
  status: z.enum(["running", "succeeded", "failed", "interrupted"]),
  step: stepSchema,
  iteration: z.int().positive(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  baseCommit: z.string().nullable(),
  lastCommit: z.string().nullable(),
  feedback: z.string().nullable(),
  sessions: z.strictObject({ coder: sessionSchema, reviewer: sessionSchema }),
  error: z.string().nullable(),
  history: z.array(stepRecordSchema).default([]),
});

export type RunState = z.output<typeof runStateSchema>;
export type AgentSession = z.output<typeof sessionSchema>;
export type StepRecord = z.output<typeof stepRecordSchema>;
export type AgentName = keyof RunState["sessions"];

export interface Run {
  paths: RunPaths;
  state: RunState;
}

export function generateRunId(now: Date): string {
  const iso = now.toISOString();
  const date = iso.slice(0, 10).replaceAll("-", "");
  const time = iso.slice(11, 19).replaceAll(":", "");
  return `${date}-${time}-${randomBytes(2).toString("hex")}`;
}

export async function createRun(project: ProjectPaths, task: string): Promise<Run> {
  const now = new Date();
  const paths = await reserveRunDirectory(project, now);
  const timestamp = now.toISOString();
  const state: RunState = {
    id: paths.id,
    task,
    status: "running",
    step: "setup",
    iteration: 1,
    createdAt: timestamp,
    updatedAt: timestamp,
    baseCommit: null,
    lastCommit: null,
    feedback: null,
    sessions: {
      coder: { id: randomUUID(), started: false },
      reviewer: { id: randomUUID(), started: false },
    },
    error: null,
    history: [],
  };
  await writeJsonAtomic(paths.state, state);
  return { paths, state };
}

export async function readRun(project: ProjectPaths, runId: string): Promise<Run> {
  const paths = runPaths(project, runId);
  return { paths, state: await readJsonFile(paths.state, runStateSchema) };
}

export async function listRuns(project: ProjectPaths): Promise<Run[]> {
  const runs: Run[] = [];
  for (const runId of await listDirectories(project.runs)) {
    try {
      runs.push(await readRun(project, runId));
    } catch {}
  }
  return runs.sort((left, right) => right.state.createdAt.localeCompare(left.state.createdAt));
}

export class RunStore {
  private current: RunState;
  private readonly file: string;
  private writes: Promise<void> = Promise.resolve();

  constructor(run: Run) {
    this.current = run.state;
    this.file = run.paths.state;
  }

  get state(): RunState {
    return this.current;
  }

  update(change: Partial<RunState>): Promise<void> {
    this.current = { ...this.current, ...change, updatedAt: new Date().toISOString() };
    const snapshot = this.current;
    this.writes = this.writes.then(() => writeJsonAtomic(this.file, snapshot));
    return this.writes;
  }

  markSessionStarted(agent: AgentName): Promise<void> {
    const session = this.current.sessions[agent];
    if (session.started) return this.writes;
    return this.update({
      sessions: { ...this.current.sessions, [agent]: { ...session, started: true } },
    });
  }
}

async function reserveRunDirectory(project: ProjectPaths, now: Date): Promise<RunPaths> {
  await mkdir(project.runs, { recursive: true });
  for (let attempt = 0; attempt < MAX_RUN_ID_ATTEMPTS; attempt += 1) {
    const paths = runPaths(project, generateRunId(now));
    try {
      await mkdir(paths.root);
      return paths;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  throw new Error(`Could not allocate a unique run id in ${project.runs}`);
}
