import { copyFile, mkdir, realpath } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { FactoryError } from "../errors.ts";
import { pathExists } from "../infra/fs.ts";
import {
  addWorktree,
  branchExists,
  deleteBranch,
  filterIgnoredPaths,
  listIgnoredFilesOutsideIgnoredDirectories,
  listWorktreePaths,
  pruneWorktrees,
  removeWorktree,
  resolveCommit,
} from "../infra/git.ts";
import { describeExit, LogFile, succeeded } from "../infra/process.ts";
import type { RunPaths } from "../project/paths.ts";
import { runLoggedShellCommand } from "./shell.ts";
import type { Workspace } from "./state.ts";

const SETUP_TAIL_BYTES = 8 * 1024;
const SETUP_COMMAND_TIMEOUT_MS = 60 * 60 * 1000;

export async function planWorkspace(repository: string, run: RunPaths): Promise<Workspace> {
  return {
    path: run.worktree,
    branch: run.branch,
    baseCommit: await resolveCommit(repository, "HEAD"),
    ready: false,
  };
}

export async function assertWorkspaceExists(workspace: Workspace): Promise<void> {
  if (!(await pathExists(workspace.path))) {
    throw new FactoryError(
      "GIT_FAILED",
      `The worktree of this run no longer exists (${workspace.path}): its work is lost, abandon the run`,
    );
  }
}

export interface EnvFiles {
  copied: string[];
  skipped: string[];
}

export async function materializeWorkspace(repository: string, workspace: Workspace): Promise<EnvFiles> {
  if (!(await isRegisteredWorktree(repository, workspace.path))) {
    if (await pathExists(workspace.path)) {
      throw new FactoryError(
        "GIT_FAILED",
        `${workspace.path} exists but is not a git worktree of ${repository}; remove it and resume the run`,
      );
    }
    await mkdir(dirname(workspace.path), { recursive: true });
    await addWorktree(repository, workspace.path, workspace.branch, workspace.baseCommit);
  }
  return copyIgnoredEnvFiles(repository, workspace.path);
}

export async function removeWorkspace(repository: string, workspace: Workspace): Promise<void> {
  if (await isRegisteredWorktree(repository, workspace.path)) {
    await removeWorktree(repository, workspace.path);
  }
  await pruneWorktrees(repository);
  if (await branchExists(repository, workspace.branch)) {
    await deleteBranch(repository, workspace.branch);
  }
}

async function isRegisteredWorktree(repository: string, path: string): Promise<boolean> {
  const target = await canonicalPath(path);
  for (const registered of await listWorktreePaths(repository)) {
    if ((await canonicalPath(registered)) === target) {
      return true;
    }
  }
  return false;
}

async function canonicalPath(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch {
    return resolve(path);
  }
}

async function copyIgnoredEnvFiles(repository: string, worktree: string): Promise<EnvFiles> {
  const envFiles = (await listIgnoredFilesOutsideIgnoredDirectories(repository)).filter((path) =>
    basename(path).startsWith(".env"),
  );
  const ignoredInWorktree = new Set(await filterIgnoredPaths(worktree, envFiles));
  const copied = envFiles.filter((path) => ignoredInWorktree.has(path));
  for (const relativePath of copied) {
    const destination = join(worktree, relativePath);
    await mkdir(dirname(destination), { recursive: true });
    await copyFile(join(repository, relativePath), destination);
  }
  return { copied, skipped: envFiles.filter((path) => !ignoredInWorktree.has(path)) };
}

export type SetupResult = { ok: true } | { ok: false; message: string };

export async function runSetup(input: {
  commands: readonly string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  signal: AbortSignal;
  logPath: string;
}): Promise<SetupResult> {
  const log = await LogFile.open(input.logPath);
  try {
    for (const command of input.commands) {
      const result = await runLoggedShellCommand({
        command,
        cwd: input.cwd,
        env: input.env,
        signal: input.signal,
        timeoutMs: SETUP_COMMAND_TIMEOUT_MS,
        log,
        tailBytes: SETUP_TAIL_BYTES,
      });
      if (!succeeded(result.process)) {
        return {
          ok: false,
          message: `setup command \`${command}\` failed (${describeExit(result.process)}); see ${input.logPath}\n${result.output.trimEnd()}`,
        };
      }
    }
    return { ok: true };
  } finally {
    await log.close();
  }
}
