import { spawnSync } from "node:child_process";
import { chmod, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { pathExists } from "../../src/infra/fs.ts";
import { createRepository, git, temporaryDirectory } from "../helpers.ts";

const CLI = fileURLToPath(new URL("../../src/cli.ts", import.meta.url));

interface CliResult {
  status: number | null;
  stdout: string;
  stderr: string;
  json: unknown;
}

function cli(cwd: string, home: string, args: string[], env: Record<string, string> = {}): CliResult {
  const environment: NodeJS.ProcessEnv = { ...process.env, FACTORY_HOME: home };
  delete environment["FACTORY_RUN_ID"];
  Object.assign(environment, env);
  const result = spawnSync(process.execPath, [CLI, ...args], { cwd, env: environment, encoding: "utf8" });
  let json: unknown = null;
  if (args.includes("--json")) {
    json = JSON.parse(result.stdout);
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, json };
}

async function fakeClaudePath(): Promise<string> {
  const directory = temporaryDirectory();
  const path = join(directory, "claude");
  await writeFile(
    path,
    `#!/usr/bin/env node
const fs = require("node:fs");
fs.readFileSync(0);
const emit = (event) => process.stdout.write(JSON.stringify(event) + "\\n");
emit({ type: "system", subtype: "init", session_id: "11111111-1111-4111-8111-111111111111" });
emit({ type: "result", subtype: "success", is_error: false, result: "done" });
`,
  );
  await chmod(path, 0o755);
  return `${directory}:${process.env["PATH"] ?? ""}`;
}

async function initializedProject(files: Record<string, string> = {}) {
  const repository = await createRepository(files);
  const home = temporaryDirectory();
  const init = cli(repository, home, ["init", "--json"]);
  expect(init.status).toBe(0);
  const config = (init.json as { config: string }).config;
  return { repository, home, config, path: await fakeClaudePath() };
}

function projectJson(repository: string, overrides: Record<string, unknown> = {}): string {
  return `${JSON.stringify(
    {
      project: repository,
      setup: [],
      checks: ["true"],
      coder: { harness: "claude-code" },
      maxIterations: 1,
      ...overrides,
    },
    null,
    2,
  )}\n`;
}

describe("factory CLI", () => {
  it("initializes a project from the repository tooling", async () => {
    const { repository, home, config } = await initializedProject({
      "package-lock.json": "{}",
      "package.json": JSON.stringify({ scripts: { test: "node --test" } }),
    });

    expect(config).toBe(join(home, "projects", "repository", "project.json"));
    const source = JSON.parse(await readFile(config, "utf8")) as { project: string; setup: string[]; checks: string[] };
    expect(source.project).toBe(repository);
    expect(source.setup).toEqual(["npm ci"]);
    expect(source.checks).toEqual(["npm run test"]);

    const again = cli(repository, home, ["init", "--json"]);
    expect(again.status).toBe(5);
    expect(again.json).toMatchObject({ error: { code: "PROJECT_EXISTS" } });
  });

  it("validates project.json with precise errors", async () => {
    const { repository, home, config } = await initializedProject();
    await writeFile(
      config,
      `${JSON.stringify({ project: repository, setup: [], checks: ["make test"], coder: { harness: "claude-code", onfail: true } }, null, 2)}\n`,
    );

    const result = cli(repository, home, ["validate", "--json"]);

    expect(result.status).toBe(3);
    expect(result.json).toMatchObject({
      project: "repository",
      config,
      valid: false,
      errors: [{ path: "coder.onfail", message: 'unknown key "onfail"' }],
      warnings: [],
    });
  });

  it("checks the environment of the project", async () => {
    const { repository, home, config } = await initializedProject();
    await writeFile(config, projectJson(`${repository}/missing`, { coder: { harness: "pi" }, checks: ["make test"] }));

    const result = cli(repository, home, ["validate", "--project", "repository", "--json"], { PATH: "/usr/bin:/bin" });

    expect(result.status).toBe(3);
    expect((result.json as { errors: { path: string; message: string }[] }).errors).toEqual([
      expect.objectContaining({ path: "project", message: `directory ${repository}/missing does not exist` }),
      expect.objectContaining({ path: "coder.harness", message: '"pi" (needed by harness pi) was not found in PATH' }),
    ]);
  });

  it("runs a project in the foreground and reports it", async () => {
    const { repository, home, config, path } = await initializedProject({ ".gitignore": ".env\n", ".env": "A=1\n" });
    await writeFile(config, projectJson(repository, { checks: ["test -f .env", "echo ok > result.txt"] }));

    const run = cli(repository, home, ["run", "Write the result", "--json"], { PATH: path });

    expect(run.status).toBe(0);
    expect(run.stderr).toContain("checks (gate) started");
    const summary = run.json as { id: string; status: string; checkpoints: { commit: string }[]; worktree: string };
    expect(summary).toMatchObject({ status: "succeeded", step: null, task: "Write the result" });
    expect(summary.checkpoints).toHaveLength(1);
    expect(await readFile(join(summary.worktree, "result.txt"), "utf8")).toBe("ok\n");

    const status = cli(repository, home, ["status", "--json"]);
    expect(status.json).toMatchObject({
      id: summary.id,
      status: "succeeded",
      flow: [
        { id: "coder", kind: "agent", onFail: { action: "retry", target: "coder", max: 1 } },
        {
          id: "checks",
          kind: "gate",
          commands: ["test -f .env", "echo ok > result.txt"],
          onFail: { action: "goto", target: "coder", max: 1 },
        },
      ],
      setup: null,
      executions: [
        { sequence: 1, stepId: "coder", outcome: "passed" },
        { sequence: 2, stepId: "checks", outcome: "passed", commit: summary.checkpoints[0]?.commit },
      ],
    });
    const byId = cli(temporaryDirectory(), home, ["status", summary.id, "--json"]);
    expect(byId.json).toMatchObject({ id: summary.id });

    const runs = cli(repository, home, ["runs", "--json"]);
    expect((runs.json as { runs: { id: string }[] }).runs.map((item) => item.id)).toEqual([summary.id]);
    expect((runs.json as { runs: object[] }).runs[0]).not.toHaveProperty("executions");

    const resume = cli(repository, home, ["resume", summary.id, "--json"]);
    expect(resume.status).toBe(5);
    expect(resume.json).toMatchObject({ error: { code: "RUN_NOT_RESUMABLE" } });
  });

  it("exits with 1 when the run fails and lets it be resumed", async () => {
    const { repository, home, config, path } = await initializedProject();
    await writeFile(config, projectJson(repository, { checks: ["test -f done.txt"] }));

    const run = cli(repository, home, ["run", "Make it pass", "--json"], { PATH: path });
    expect(run.status).toBe(1);
    const failed = run.json as { id: string; worktree: string; error: { message: string } };
    expect(failed.error.message).toContain('step "checks" failed again after sending work back 1 time(s)');

    await writeFile(join(failed.worktree, "done.txt"), "");
    const resume = cli(repository, home, ["resume", failed.id], { PATH: path });
    expect(resume.status).toBe(0);
    expect(resume.stdout).toContain("succeeded");
  });

  it("runs in the background, stops and abandons a run", async () => {
    const { repository, home, config, path } = await initializedProject();
    await writeFile(config, projectJson(repository, { checks: ["sleep 30"] }));

    const detached = cli(repository, home, ["run", "Wait", "--detach", "--json"], { PATH: path });
    expect(detached.status).toBe(0);
    const { id, status, pid } = detached.json as { id: string; status: string; pid: number };
    expect(status).toBe("running");
    expect(pid).toBeGreaterThan(0);

    expect(cli(repository, home, ["resume", id, "--json"]).json).toMatchObject({ error: { code: "RUN_LOCKED" } });
    expect(cli(repository, home, ["abandon", id, "--json"]).json).toMatchObject({ error: { code: "RUN_LOCKED" } });

    const stopped = cli(repository, home, ["stop", id, "--json"]);
    expect(stopped.status).toBe(0);
    expect(stopped.json).toMatchObject({ id, status: "interrupted", pid: null });
    expect(await readFile(join(home, "projects", "repository", "runs", id, "process.log"), "utf8")).toContain("run interrupted");

    expect(cli(repository, home, ["clean", id, "--json"]).json).toMatchObject({ error: { code: "RUN_NOT_FINISHED" } });
    expect(cli(repository, home, ["abandon", id, "--json"]).json).toMatchObject({ status: "abandoned" });
    expect(cli(repository, home, ["resume", id, "--json"]).status).toBe(5);

    const worktree = join(home, "projects", "repository", "worktrees", id);
    const cleaned = cli(repository, home, ["clean", id, "--json"]);
    expect(cleaned.status).toBe(0);
    expect(cleaned.json).toMatchObject({ id, status: "abandoned", worktree: null, branch: null });
    expect((cleaned.json as { cleanedAt: string | null }).cleanedAt).not.toBeNull();
    expect(await pathExists(worktree)).toBe(false);
    expect(git(repository, "branch", "--list", `factory/${id}`)).toBe("");
    expect(git(repository, "worktree", "list")).not.toContain(id);
  });

  it("lists runs even when one of them is unreadable", async () => {
    const { repository, home, config, path } = await initializedProject();
    await writeFile(config, projectJson(repository));
    const first = cli(repository, home, ["run", "First", "--json"], { PATH: path }).json as { id: string; paths: { state: string } };
    const second = cli(repository, home, ["run", "Second", "--json"], { PATH: path }).json as { id: string };
    await writeFile(first.paths.state, "{ broken");

    const runs = cli(repository, home, ["runs", "--json"]);

    expect(runs.status).toBe(0);
    const listing = runs.json as { runs: { id: string }[]; unreadable: { run: string; message: string }[] };
    expect(listing.runs.map((run) => run.id)).toEqual([second.id]);
    expect(listing.unreadable).toEqual([
      { project: "repository", run: first.id, message: expect.stringContaining("is not valid JSON") },
    ]);
  });

  it("refuses to start a factory from inside a run", async () => {
    const { repository, home } = await initializedProject();

    const result = cli(repository, home, ["run", "Nested", "--json"], { FACTORY_RUN_ID: "parent" });

    expect(result.status).toBe(5);
    expect(result.json).toMatchObject({ error: { code: "RECURSIVE_RUN" } });
  });

  it("reports missing projects and runs", async () => {
    const repository = await createRepository();
    const home = temporaryDirectory();

    expect(cli(repository, home, ["run", "x", "--json"])).toMatchObject({
      status: 4,
      json: { error: { code: "PROJECT_NOT_FOUND" } },
    });
    expect(cli(temporaryDirectory(), home, ["validate", "--json"])).toMatchObject({
      status: 4,
      json: { error: { code: "NOT_A_GIT_REPOSITORY" } },
    });
    expect(cli(repository, home, ["status", "20260101-000000-abcd", "--json"])).toMatchObject({
      status: 4,
      json: { error: { code: "RUN_NOT_FOUND" } },
    });
  });

  it("reports usage errors as JSON", () => {
    const result = cli(temporaryDirectory(), temporaryDirectory(), ["frobnicate", "--json"]);

    expect(result.status).toBe(2);
    expect(result.json).toMatchObject({ error: { code: "USAGE", message: "unknown command 'frobnicate'" } });
  });
});
