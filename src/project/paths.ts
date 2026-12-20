import { homedir } from "node:os";
import path from "node:path";

export const DEFAULT_FACTORY_HOME = path.join(homedir(), ".factory");

export interface ProjectPaths {
  id: string;
  root: string;
  config: string;
  runs: string;
  worktrees: string;
  memory: string;
}

export interface RunPaths {
  id: string;
  root: string;
  state: string;
  lock: string;
  processLog: string;
  worktree: string;
  branch: string;
}

export function projectPaths(factoryHome: string, projectId: string): ProjectPaths {
  const root = path.join(factoryHome, "projects", projectId);
  return {
    id: projectId,
    root,
    config: path.join(root, "factory.json"),
    runs: path.join(root, "runs"),
    worktrees: path.join(root, "worktrees"),
    memory: path.join(root, "memory"),
  };
}

export function runPaths(project: ProjectPaths, runId: string): RunPaths {
  const root = path.join(project.runs, runId);
  return {
    id: runId,
    root,
    state: path.join(root, "state.json"),
    lock: path.join(root, "lock"),
    processLog: path.join(root, "process.log"),
    worktree: path.join(project.worktrees, runId),
    branch: `factory/${runId}`,
  };
}

export function iterationDirectory(run: RunPaths, iteration: number): string {
  return path.join(run.root, "iterations", String(iteration));
}
