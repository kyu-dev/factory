import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach } from "vitest";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

export function temporaryDirectory(): string {
  const path = realpathSync(mkdtempSync(join(tmpdir(), "factory-test-")));
  temporaryDirectories.push(path);
  return path;
}

export async function writeFiles(root: string, files: Record<string, string>): Promise<void> {
  for (const [relativePath, content] of Object.entries(files)) {
    const path = join(root, relativePath);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content, "utf8");
  }
}

export function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

export async function createRepository(files: Record<string, string> = {}): Promise<string> {
  const root = join(temporaryDirectory(), "repository");
  await mkdir(root);
  git(root, "init", "--quiet", "--initial-branch=main");
  git(root, "config", "user.email", "test@example.com");
  git(root, "config", "user.name", "Factory Test");
  await writeFiles(root, { "README.md": "# test\n", ...files });
  git(root, "add", "--all");
  git(root, "commit", "--quiet", "--message", "initial");
  return root;
}
