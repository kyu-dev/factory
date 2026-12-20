import { execFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import { promisify } from "node:util";
import { FactoryError, isNodeError } from "../errors.ts";

const execFileAsync = promisify(execFile);
const MAX_GIT_OUTPUT_BYTES = 64 * 1024 * 1024;

interface GitResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

interface ExecFileFailure extends Error {
  code?: number | string;
  stdout?: string;
  stderr?: string;
}

async function runGit(cwd: string, args: readonly string[], input = ""): Promise<GitResult> {
  try {
    const execution = execFileAsync("git", args, { cwd, maxBuffer: MAX_GIT_OUTPUT_BYTES });
    const stdin = execution.child.stdin;
    if (stdin) {
      stdin.on("error", (error) => {
        if (!isNodeError(error, "EPIPE")) {
          execution.child.emit("error", error);
        }
      });
      stdin.end(input);
    }
    const { stdout, stderr } = await execution;
    return { stdout, stderr, exitCode: 0 };
  } catch (error) {
    const failure = error as ExecFileFailure;
    if (typeof failure.code === "number") {
      return { stdout: failure.stdout ?? "", stderr: failure.stderr ?? "", exitCode: failure.code };
    }
    throw new FactoryError("GIT_FAILED", `Could not run git in ${cwd}: ${failure.message}`);
  }
}

async function git(cwd: string, args: readonly string[]): Promise<string> {
  const result = await runGit(cwd, args);
  if (result.exitCode !== 0) {
    const reason = result.stderr.trim() || `exit code ${result.exitCode}`;
    throw new FactoryError("GIT_FAILED", `git ${args.join(" ")} failed in ${cwd}: ${reason}`);
  }
  return result.stdout;
}

export async function findRepositoryRoot(cwd: string): Promise<string | null> {
  const result = await runGit(cwd, ["rev-parse", "--show-toplevel"]);
  if (result.exitCode !== 0) {
    return null;
  }
  return realpath(result.stdout.trim());
}

export async function resolveCommit(repository: string, ref: string): Promise<string> {
  return (await git(repository, ["rev-parse", "--verify", `${ref}^{commit}`])).trim();
}

export async function branchExists(repository: string, branch: string): Promise<boolean> {
  const result = await runGit(repository, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]);
  return result.exitCode === 0;
}

export async function listWorktreePaths(repository: string): Promise<string[]> {
  const output = await git(repository, ["worktree", "list", "--porcelain", "-z"]);
  return output
    .split("\0")
    .filter((field) => field.startsWith("worktree "))
    .map((field) => field.slice("worktree ".length));
}

export async function addWorktree(
  repository: string,
  path: string,
  branch: string,
  baseCommit: string,
): Promise<void> {
  if (await branchExists(repository, branch)) {
    await git(repository, ["worktree", "add", path, branch]);
    return;
  }
  await git(repository, ["worktree", "add", "-b", branch, path, baseCommit]);
}

export async function removeWorktree(repository: string, path: string): Promise<void> {
  await git(repository, ["worktree", "remove", "--force", path]);
}

export async function pruneWorktrees(repository: string): Promise<void> {
  await git(repository, ["worktree", "prune"]);
}

export async function deleteBranch(repository: string, branch: string): Promise<void> {
  await git(repository, ["branch", "--delete", "--force", branch]);
}

export async function listIgnoredFilesOutsideIgnoredDirectories(repository: string): Promise<string[]> {
  const output = await git(repository, ["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"]);
  return output.split("\0").filter((entry) => entry !== "" && !entry.endsWith("/"));
}

export async function filterIgnoredPaths(cwd: string, paths: readonly string[]): Promise<string[]> {
  if (paths.length === 0) {
    return [];
  }
  const result = await runGit(cwd, ["check-ignore", "--stdin", "-z"], paths.map((path) => `${path}\0`).join(""));
  if (result.exitCode === 1) {
    return [];
  }
  if (result.exitCode !== 0) {
    throw new FactoryError("GIT_FAILED", `git check-ignore failed in ${cwd}: ${result.stderr.trim()}`);
  }
  return result.stdout.split("\0").filter((path) => path !== "");
}

export async function snapshotWorktree(cwd: string): Promise<string> {
  await git(cwd, ["add", "--all"]);
  const tree = (await git(cwd, ["write-tree"])).trim();
  await git(cwd, ["reset", "--quiet"]);
  return tree;
}

export async function restoreWorktree(cwd: string, tree: string): Promise<void> {
  await git(cwd, ["add", "--all"]);
  await git(cwd, ["read-tree", "--reset", "-u", tree]);
  await git(cwd, ["clean", "-fd", "--quiet"]);
  await git(cwd, ["reset", "--quiet"]);
}

export async function commitAll(worktree: string, message: string): Promise<string | null> {
  await git(worktree, ["add", "--all"]);
  const diff = await runGit(worktree, ["diff", "--cached", "--quiet"]);
  if (diff.exitCode === 0) {
    return null;
  }
  if (diff.exitCode !== 1) {
    throw new FactoryError("GIT_FAILED", `git diff --cached --quiet failed in ${worktree}: ${diff.stderr.trim()}`);
  }
  await git(worktree, ["commit", "--no-verify", "--quiet", "--message", message]);
  return resolveCommit(worktree, "HEAD");
}
