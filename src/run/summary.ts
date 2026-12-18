import { readLiveLockOwner } from "./lock.ts";
import type { RunLocation } from "./run-store.ts";
import type { Feedback, RunError, RunState, RunStatus } from "./state.ts";

export interface RunSummary {
  id: string;
  project: string;
  task: string;
  status: RunStatus;
  pid: number | null;
  step: string | null;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
  failures: Record<string, number>;
  error: RunError | null;
  feedback: Feedback | null;
  worktree: string | null;
  branch: string | null;
  baseCommit: string | null;
  cleanedAt: string | null;
  checkpoints: RunState["checkpoints"];
  paths: {
    run: string;
    state: string;
    events: string;
    processLog: string;
    setupLog: string;
  };
}

export type RunListItem = Omit<RunSummary, "feedback"> & { feedback: Pick<Feedback, "source" | "kind"> | null };

export function toListItem(summary: RunSummary): RunListItem {
  const { feedback } = summary;
  return { ...summary, feedback: feedback === null ? null : { source: feedback.source, kind: feedback.kind } };
}

export async function summarizeRun(location: RunLocation, state: RunState): Promise<RunSummary> {
  const owner = await readLiveLockOwner(location.run);
  return {
    id: state.id,
    project: state.project,
    task: state.task,
    status: effectiveStatus(state.status, owner !== null),
    pid: owner?.pid ?? null,
    step: state.cursor?.stepId ?? null,
    createdAt: state.createdAt,
    updatedAt: state.updatedAt,
    finishedAt: state.finishedAt,
    failures: state.failures,
    error: state.error,
    feedback: state.feedback,
    worktree: state.cleanedAt === null ? (state.workspace?.path ?? null) : null,
    branch: state.cleanedAt === null ? (state.workspace?.branch ?? null) : null,
    baseCommit: state.workspace?.baseCommit ?? null,
    cleanedAt: state.cleanedAt,
    checkpoints: state.checkpoints,
    paths: {
      run: location.run.root,
      state: location.run.state,
      events: location.run.events,
      processLog: location.run.processLog,
      setupLog: location.run.setupLog,
    },
  };
}

function effectiveStatus(stored: RunStatus, locked: boolean): RunStatus {
  if (locked) {
    return "running";
  }
  return stored === "running" ? "interrupted" : stored;
}
