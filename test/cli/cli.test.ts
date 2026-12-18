import { spawnSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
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

async function initializedProject(files: Record<string, string> = {}) {
  const repository = await createRepository(files);
  const home = temporaryDirectory();
  const init = cli(repository, home, ["init", "--json"]);
  expect(init.status).toBe(0);
  const factory = (init.json as { factory: string }).factory;
  return { repository, home, factory };
}

describe("factory CLI", () => {
  it("initializes a project from the repository tooling", async () => {
    const { repository, home, factory } = await initializedProject({
      "package-lock.json": "{}",
      "package.json": JSON.stringify({ scripts: { test: "node --test" } }),
    });

    expect(factory).toBe(join(home, "projects", "repository", "factory.yaml"));
    const source = await readFile(factory, "utf8");
    expect(source).toContain(`project: ${repository}`);
    expect(source).toContain("- npm ci");
    expect(source).toContain("- npm run test");

    const again = cli(repository, home, ["init", "--json"]);
    expect(again.status).toBe(5);
    expect(again.json).toMatchObject({ error: { code: "PROJECT_EXISTS" } });
  });

  it("validates the factory with precise errors", async () => {
    const { repository, home, factory } = await initializedProject();
    await writeFile(factory, `project: ${repository}\nflow:\n  - gate: [make test]\n    onfail: retry\n`);

    const result = cli(repository, home, ["validate", "--json"]);

    expect(result.status).toBe(3);
    expect(result.json).toEqual({
      project: "repository",
      factory,
      valid: false,
      errors: [
        {
          path: "flow[0].onfail",
          line: 4,
          column: 5,
          message: 'unknown key "onfail" (did you mean "on_fail"?); allowed keys: gate, on_fail, max, timeout',
        },
      ],
      warnings: [],
    });
  });

  it("checks the environment of the factory", async () => {
    const { repository, home, factory } = await initializedProject();
    await writeFile(
      factory,
      `project: ${repository}/missing\nagents:\n  coder: { harness: pi, prompt: x }\nflow:\n  - agent: coder\n  - gate: [make test]\n`,
    );

    const result = cli(repository, home, ["validate", "--project", "repository", "--json"], { PATH: "/usr/bin:/bin" });

    expect(result.status).toBe(3);
    expect((result.json as { errors: { path: string; message: string }[] }).errors).toEqual([
      expect.objectContaining({ path: "project", message: `directory ${repository}/missing does not exist` }),
      expect.objectContaining({ path: "agents.coder.harness", message: '"pi" (needed by harness pi) was not found in PATH' }),
    ]);
  });

  it("runs a factory in the foreground and reports it", async () => {
    const { repository, home, factory } = await initializedProject({ ".gitignore": ".env\n", ".env": "A=1\n" });
    await writeFile(factory, `project: ${repository}\nflow:\n  - gate:\n      - test -f .env\n      - echo ok > result.txt\n`);

    const run = cli(repository, home, ["run", "Write the result", "--json"]);

    expect(run.status).toBe(0);
    expect(run.stderr).toContain("gate (gate) started");
    const summary = run.json as { id: string; status: string; checkpoints: { commit: string }[]; worktree: string };
    expect(summary).toMatchObject({ status: "succeeded", step: null, task: "Write the result" });
    expect(summary.checkpoints).toHaveLength(1);
    expect(await readFile(join(summary.worktree, "result.txt"), "utf8")).toBe("ok\n");

    const status = cli(repository, home, ["status", "--json"]);
    expect(status.json).toMatchObject({
      id: summary.id,
      status: "succeeded",
      flow: [{ id: "gate", kind: "gate", commands: ["test -f .env", "echo ok > result.txt"], onFail: null }],
      setup: null,
      executions: [{ sequence: 1, stepId: "gate", outcome: "passed", commit: summary.checkpoints[0]?.commit }],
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
    const { repository, home, factory } = await initializedProject();
    await writeFile(factory, `project: ${repository}\nflow:\n  - gate: [test -f done.txt]\n`);

    const run = cli(repository, home, ["run", "Make it pass", "--json"]);
    expect(run.status).toBe(1);
    const failed = run.json as { id: string; worktree: string; error: { message: string } };
    expect(failed.error.message).toContain('step "gate" failed and has no on_fail policy');

    await writeFile(join(failed.worktree, "done.txt"), "");
    const resume = cli(repository, home, ["resume", failed.id]);
    expect(resume.status).toBe(0);
    expect(resume.stdout).toContain("succeeded");
  });

  it("runs in the background, stops and abandons a run", async () => {
    const { repository, home, factory } = await initializedProject();
    await writeFile(factory, `project: ${repository}\nflow:\n  - gate: [sleep 30]\n`);

    const detached = cli(repository, home, ["run", "Wait", "--detach", "--json"]);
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
    const { repository, home, factory } = await initializedProject();
    await writeFile(factory, `project: ${repository}\nflow:\n  - gate: ["true"]\n`);
    const first = cli(repository, home, ["run", "First", "--json"]).json as { id: string; paths: { state: string } };
    const second = cli(repository, home, ["run", "Second", "--json"]).json as { id: string };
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
