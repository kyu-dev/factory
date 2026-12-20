import { copyFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { pathExists } from "../infra/fs.js";
import { addWorktree, headCommit, keepIgnored, listIgnoredFiles } from "../infra/git.js";

export interface SetupOptions {
  repo: string;
  worktreePath: string;
  branch: string;
}

export interface SetupResult {
  baseCommit: string;
  copiedEnvFiles: string[];
}

export function isEnvFile(relativePath: string): boolean {
  return path.basename(relativePath).startsWith(".env");
}

export async function runSetup({ repo, worktreePath, branch }: SetupOptions): Promise<SetupResult> {
  if (!(await pathExists(worktreePath))) await addWorktree(repo, worktreePath, branch);
  const copiedEnvFiles = await copyEnvFiles(repo, worktreePath);
  return { baseCommit: await headCommit(worktreePath), copiedEnvFiles };
}

async function copyEnvFiles(repo: string, worktreePath: string): Promise<string[]> {
  const envFiles = (await listIgnoredFiles(repo)).filter(isEnvFile);
  const stillIgnoredInWorktree = await keepIgnored(worktreePath, envFiles);
  for (const file of stillIgnoredInWorktree) {
    const target = path.join(worktreePath, file);
    await mkdir(path.dirname(target), { recursive: true });
    await copyFile(path.join(repo, file), target);
  }
  return stillIgnoredInWorktree;
}
