import { runProcess } from "./process.js";

export interface GitResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export class GitError extends Error {
  readonly args: readonly string[];
  readonly result: GitResult;

  constructor(args: readonly string[], result: GitResult) {
    super(`git ${args.join(" ")} exited with ${result.exitCode}: ${result.stderr.trim()}`);
    this.name = "GitError";
    this.args = args;
    this.result = result;
  }
}

export async function runGit(
  cwd: string,
  args: readonly string[],
  input?: string,
): Promise<GitResult> {
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  const result = await runProcess("git", args, {
    cwd,
    input,
    onStdout: (chunk) => stdout.push(chunk),
    onStderr: (chunk) => stderr.push(chunk),
  });
  return {
    exitCode: result.exitCode ?? 1,
    stdout: Buffer.concat(stdout).toString("utf8"),
    stderr: Buffer.concat(stderr).toString("utf8"),
  };
}

async function git(cwd: string, args: readonly string[], input?: string): Promise<string> {
  const result = await runGit(cwd, args, input);
  if (result.exitCode !== 0) throw new GitError(args, result);
  return result.stdout;
}

function splitNul(output: string): string[] {
  return output.split("\0").filter((entry) => entry !== "");
}

export async function addWorktree(repo: string, worktreePath: string, branch: string) {
  await git(repo, ["worktree", "add", "-b", branch, worktreePath, "HEAD"]);
}

export async function listIgnoredFiles(repo: string): Promise<string[]> {
  const output = await git(repo, [
    "ls-files",
    "--others",
    "--ignored",
    "--exclude-standard",
    "--directory",
    "-z",
  ]);
  return splitNul(output).filter((entry) => !entry.endsWith("/"));
}

export async function keepIgnored(cwd: string, paths: readonly string[]): Promise<string[]> {
  if (paths.length === 0) return [];
  const args = ["check-ignore", "-z", "--stdin"];
  const result = await runGit(cwd, args, `${paths.join("\0")}\0`);
  const noneIgnored = result.exitCode === 1;
  if (noneIgnored) return [];
  if (result.exitCode !== 0) throw new GitError(args, result);
  return splitNul(result.stdout);
}

export async function headCommit(cwd: string): Promise<string> {
  return (await git(cwd, ["rev-parse", "HEAD"])).trim();
}

export async function snapshotWorktree(cwd: string): Promise<string> {
  await git(cwd, ["add", "--all"]);
  const tree = (await git(cwd, ["write-tree"])).trim();
  await git(cwd, ["reset", "--quiet"]);
  return tree;
}

export async function restoreWorktree(cwd: string, tree: string) {
  await git(cwd, ["add", "--all"]);
  await git(cwd, ["read-tree", "--reset", "-u", tree]);
  await git(cwd, ["clean", "-fd", "--quiet"]);
  await git(cwd, ["reset", "--quiet"]);
}

export async function commitAll(cwd: string, message: string): Promise<string | null> {
  await git(cwd, ["add", "--all"]);
  const diffArgs = ["diff", "--cached", "--quiet"];
  const diff = await runGit(cwd, diffArgs);
  const nothingToCommit = diff.exitCode === 0;
  if (nothingToCommit) return null;
  if (diff.exitCode !== 1) throw new GitError(diffArgs, diff);
  await git(cwd, ["commit", "--no-verify", "--quiet", "--file", "-"], message);
  return headCommit(cwd);
}

export async function repositoryRoot(cwd: string): Promise<string | null> {
  const result = await runGit(cwd, ["rev-parse", "--show-toplevel"]);
  return result.exitCode === 0 ? result.stdout.trim() : null;
}
