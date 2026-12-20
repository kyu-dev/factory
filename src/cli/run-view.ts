import { type ProjectPaths, runPaths } from "../project/paths.js";
import { readLockHolder } from "../run/lock.js";
import { listRuns, type RunState } from "../run/state.js";

export interface RunView extends RunState {
  project: string;
  branch: string;
  worktree: string;
  directory: string;
  pid: number | null;
}

export async function describeRun(project: ProjectPaths, state: RunState): Promise<RunView> {
  const paths = runPaths(project, state.id);
  return {
    ...state,
    project: project.id,
    branch: paths.branch,
    worktree: paths.worktree,
    directory: paths.root,
    pid: await readLockHolder(paths.lock),
  };
}

export async function listRunViews(projects: readonly ProjectPaths[]): Promise<RunView[]> {
  const views: RunView[] = [];
  for (const project of projects) {
    for (const run of await listRuns(project)) views.push(await describeRun(project, run.state));
  }
  return views.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
}
