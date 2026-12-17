import { homedir } from "node:os";
import { join, resolve } from "node:path";

export interface ProjectPaths {
  id: string;
  root: string;
  factory: string;
  worktrees: string;
  runs: string;
  memory: string;
}

export interface RunPaths {
  id: string;
  root: string;
  state: string;
  events: string;
  lock: string;
  lockGuard: string;
  setupLog: string;
  processLog: string;
  factorySnapshot: string;
  worktree: string;
  branch: string;
}

export function resolveFactoryHome(env: NodeJS.ProcessEnv): string {
  const configured = env["FACTORY_HOME"];
  return configured !== undefined && configured !== "" ? resolve(configured) : join(homedir(), ".factory");
}

export function projectsDirectory(home: string): string {
  return join(home, "projects");
}

export function projectPaths(home: string, id: string): ProjectPaths {
  const root = join(projectsDirectory(home), id);
  return {
    id,
    root,
    factory: join(root, "factory.yaml"),
    worktrees: join(root, "worktrees"),
    runs: join(root, "runs"),
    memory: join(root, "memory"),
  };
}

export function runPaths(project: ProjectPaths, runId: string): RunPaths {
  const root = join(project.runs, runId);
  return {
    id: runId,
    root,
    state: join(root, "state.json"),
    events: join(root, "events.jsonl"),
    lock: join(root, "lock"),
    lockGuard: join(root, "lock.guard"),
    setupLog: join(root, "setup.log"),
    processLog: join(root, "process.log"),
    factorySnapshot: join(root, "factory.yaml"),
    worktree: join(project.worktrees, runId),
    branch: `factory/${runId}`,
  };
}

export function executionDirectory(run: RunPaths, sequence: number, stepId: string): string {
  return join(run.root, `${String(sequence).padStart(4, "0")}-${stepId}`);
}
