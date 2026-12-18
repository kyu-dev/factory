import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { pathExists } from "../../src/infra/fs.ts";
import { projectPaths, runPaths } from "../../src/project/paths.ts";
import { materializeWorkspace, planWorkspace } from "../../src/run/workspace.ts";
import { createRepository, git, temporaryDirectory, writeFiles } from "../helpers.ts";

describe("materializeWorkspace", () => {
  it("copies only the env files that stay ignored in the worktree", async () => {
    const repository = await createRepository({ ".gitignore": ".env\n" });
    await writeFiles(repository, {
      ".gitignore": ".env\n.env.local\n",
      ".env": "SECRET=committed-rule\n",
      ".env.local": "SECRET=uncommitted-rule\n",
    });
    const run = runPaths(projectPaths(temporaryDirectory(), "demo"), "run-1");
    const workspace = await planWorkspace(repository, run);

    const envFiles = await materializeWorkspace(repository, workspace);

    expect(envFiles).toEqual({ copied: [".env"], skipped: [".env.local"] });
    expect(await readFile(join(workspace.path, ".env"), "utf8")).toBe("SECRET=committed-rule\n");
    expect(await pathExists(join(workspace.path, ".env.local"))).toBe(false);
    expect(git(workspace.path, "status", "--porcelain")).toBe("");
  });
});
