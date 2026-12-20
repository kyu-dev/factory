import { type FactoryConfig, loadFactoryConfig } from "../project/config.js";
import { type ProjectPaths, runPaths } from "../project/paths.js";
import { readLockHolder } from "../run/lock.js";
import { listRuns, type RunState } from "../run/state.js";

export type RunSettings = Pick<FactoryConfig, "coder" | "reviewer" | "maxIterations">;

export interface RunView extends RunState {
  project: string;
  branch: string;
  worktree: string;
  directory: string;
  pid: number | null;
  settings: RunSettings | null;
}

export async function describeRun(project: ProjectPaths, state: RunState): Promise<RunView> {
  return toView(project, state, await readSettings(project));
}

export async function listRunViews(projects: readonly ProjectPaths[]): Promise<RunView[]> {
  const views: RunView[] = [];
  for (const project of projects) {
    const settings = await readSettings(project);
    for (const run of await listRuns(project))
      views.push(await toView(project, run.state, settings));
  }
  return views.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
}

async function toView(
  project: ProjectPaths,
  state: RunState,
  settings: RunSettings | null,
): Promise<RunView> {
  const paths = runPaths(project, state.id);
  return {
    ...state,
    project: project.id,
    branch: paths.branch,
    worktree: paths.worktree,
    directory: paths.root,
    pid: await readLockHolder(paths.lock),
    settings,
  };
}

async function readSettings(project: ProjectPaths): Promise<RunSettings | null> {
  try {
    const { coder, reviewer, maxIterations } = await loadFactoryConfig(project);
    return { coder, reviewer, maxIterations };
  } catch {
    return null;
  }
}
