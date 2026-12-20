import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { filterIgnoredPaths, restoreWorktree, snapshotWorktree } from "../../src/infra/git.ts";
import { createRepository, git, temporaryDirectory, writeFiles } from "../helpers.ts";

const STDIN_PATH_COUNT = 100_000;

describe("git stdin", () => {
  it("does not crash with EPIPE when git exits before reading stdin", async () => {
    const paths = Array.from({ length: STDIN_PATH_COUNT }, (_, index) => `file-${index}`);

    await expect(filterIgnoredPaths(temporaryDirectory(), paths)).rejects.toMatchObject({ code: "GIT_FAILED" });
  });
});

describe("worktree snapshot", () => {
  it("restores tracked and untracked files and drops later additions", async () => {
    const repository = await createRepository();
    await writeFiles(repository, { "kept.txt": "v1\n", "new.txt": "new\n" });
    const snapshot = await snapshotWorktree(repository);
    await writeFiles(repository, { "kept.txt": "edited\n", "evil.txt": "evil\n" });

    await restoreWorktree(repository, snapshot);

    expect(await readFile(join(repository, "kept.txt"), "utf8")).toBe("v1\n");
    expect(await readFile(join(repository, "new.txt"), "utf8")).toBe("new\n");
    expect(git(repository, "status", "--porcelain")).toBe("?? kept.txt\n?? new.txt");
    expect(git(repository, "show", "HEAD:README.md")).toBe("# test");
  });
});
