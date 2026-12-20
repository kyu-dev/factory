#!/usr/bin/env node
import { open } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { spawnDetached } from "./infra/process.js";
import { prepareRun, type RunOptions, resumeRun, startRun } from "./loop.js";
import { DEFAULT_FACTORY_HOME, type ProjectPaths, runPaths } from "./project/paths.js";
import { findRunProject, initProject, listProjects, resolveProject } from "./project/projects.js";
import { readLockHolder } from "./run/lock.js";
import { listRuns, type RunState, readRun } from "./run/state.js";

const USAGE = `Usage: factory <command> [options]

Commands:
  init                       create the project of the current repository
  run <task> [--detach]      start a run, e.g. factory run "Implement memory/foo.md"
  resume <run-id> [--detach] resume an interrupted or failed run
  status [run-id]            show a run (default: the latest run of the project)
  runs [--all]               list the runs of the project, or of every project
  stop <run-id>              interrupt a running run; it can be resumed later

Options:
  --project <id>  project id (default: the project of the current repository)
  --id <id>       project id to create with init (default: the repository name)
  --detach        run in the background and return immediately
  --all           with runs: list the runs of every project
  --json          print one JSON document on stdout
`;

const SHUTDOWN_SIGNALS: readonly NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];
const START_TIMEOUT_MS = 10_000;
const STOP_TIMEOUT_MS = 30_000;
const POLL_INTERVAL_MS = 100;

const ExitCode = { success: 0, failure: 1, usage: 2 } as const;

class UsageError extends Error {}

interface Flags {
  json: boolean;
  detach: boolean;
  all: boolean;
  project: string | undefined;
  id: string | undefined;
}

interface RunView extends RunState {
  project: string;
  branch: string;
  worktree: string;
  directory: string;
  pid: number | null;
}

async function main(args: readonly string[]): Promise<number> {
  const json = args.includes("--json");
  try {
    const { command, operands, flags } = parseCommandLine(args);
    return await dispatch(command, operands, flags);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (json) print(true, { error: { message } }, () => "");
    else process.stderr.write(`error: ${message}\n${error instanceof UsageError ? USAGE : ""}`);
    return error instanceof UsageError ? ExitCode.usage : ExitCode.failure;
  }
}

function parseCommandLine(args: readonly string[]) {
  let parsed: ReturnType<typeof parseOptions>;
  try {
    parsed = parseOptions(args);
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
  const [command, ...operands] = parsed.positionals;
  const { values } = parsed;
  const flags: Flags = {
    json: values.json ?? false,
    detach: values.detach ?? false,
    all: values.all ?? false,
    project: values.project,
    id: values.id,
  };
  return { command, operands, flags };
}

function parseOptions(args: readonly string[]) {
  return parseArgs({
    args: [...args],
    allowPositionals: true,
    options: {
      json: { type: "boolean" },
      detach: { type: "boolean" },
      all: { type: "boolean" },
      project: { type: "string" },
      id: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
}

async function dispatch(
  command: string | undefined,
  operands: readonly string[],
  flags: Flags,
): Promise<number> {
  const selection = { projectId: flags.project, cwd: process.cwd() };
  switch (command) {
    case "init": {
      const project = await initProject(DEFAULT_FACTORY_HOME, {
        ...selection,
        projectId: flags.id,
      });
      print(flags.json, { project: project.id, config: project.config }, () =>
        [`Created project ${project.id}.`, `Fill in the gates of ${project.config}.`].join("\n"),
      );
      return ExitCode.success;
    }
    case "run": {
      const task = requireOperand(operands, "<task>");
      const project = await resolveProject(DEFAULT_FACTORY_HOME, selection);
      if (flags.detach) {
        const state = await prepareRun(project, task);
        return reportDetached(project, await launchInBackground(project, state.id), flags);
      }
      return reportFinished(
        project,
        await withShutdownSignal((options) => startRun(project, task, options)),
        flags,
      );
    }
    case "resume": {
      const runId = requireOperand(operands, "<run-id>");
      const project = await runProject(runId, flags);
      if (flags.detach) {
        return reportDetached(project, await launchInBackground(project, runId), flags);
      }
      return reportFinished(
        project,
        await withShutdownSignal((options) => resumeRun(project, runId, options)),
        flags,
      );
    }
    case "status": {
      const [runId] = operands;
      const project =
        runId === undefined
          ? await resolveProject(DEFAULT_FACTORY_HOME, selection)
          : await runProject(runId, flags);
      const state =
        runId === undefined ? await latestRun(project) : await readState(project, runId);
      const view = await describeRun(project, state);
      print(flags.json, view, renderRun);
      return ExitCode.success;
    }
    case "runs": {
      const projects = flags.all
        ? await listProjects(DEFAULT_FACTORY_HOME)
        : [await resolveProject(DEFAULT_FACTORY_HOME, selection)];
      const runs = await listRunViews(projects);
      print(flags.json, { runs }, () => renderRunList(runs));
      return ExitCode.success;
    }
    case "stop": {
      const runId = requireOperand(operands, "<run-id>");
      const project = await runProject(runId, flags);
      const state = await stopRun(project, runId);
      print(flags.json, await describeRun(project, state), renderRun);
      return ExitCode.success;
    }
    case undefined:
      process.stdout.write(USAGE);
      return ExitCode.success;
    default:
      throw new UsageError(`Unknown command "${command}"`);
  }
}

function requireOperand(operands: readonly string[], name: string): string {
  const [value] = operands;
  if (value === undefined || value.trim() === "") throw new UsageError(`Missing ${name}`);
  return value;
}

function runProject(runId: string, flags: Flags): Promise<ProjectPaths> {
  return flags.project === undefined
    ? findRunProject(DEFAULT_FACTORY_HOME, runId)
    : resolveProject(DEFAULT_FACTORY_HOME, { projectId: flags.project, cwd: process.cwd() });
}

async function listRunViews(projects: readonly ProjectPaths[]): Promise<RunView[]> {
  const views: RunView[] = [];
  for (const project of projects) {
    for (const run of await listRuns(project)) views.push(await describeRun(project, run.state));
  }
  return views.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
}

async function readState(project: ProjectPaths, runId: string): Promise<RunState> {
  return (await readRun(project, runId)).state;
}

async function latestRun(project: ProjectPaths): Promise<RunState> {
  const [latest] = await listRuns(project);
  if (latest === undefined) throw new Error(`Project ${project.id} has no runs yet`);
  return latest.state;
}

async function withShutdownSignal(
  execute: (options: RunOptions) => Promise<RunState>,
): Promise<RunState> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  for (const signal of SHUTDOWN_SIGNALS) process.on(signal, abort);
  try {
    return await execute({ signal: controller.signal, onStateChange: reportProgress });
  } finally {
    for (const signal of SHUTDOWN_SIGNALS) process.off(signal, abort);
  }
}

function reportProgress(state: RunState) {
  const time = new Date().toISOString().slice(11, 19);
  const where = state.status === "running" ? `iteration ${state.iteration} · ${state.step}` : "";
  process.stderr.write(`[${time}] ${state.id} ${state.status} ${where}\n`);
}

async function launchInBackground(project: ProjectPaths, runId: string): Promise<RunState> {
  const paths = runPaths(project, runId);
  const log = await open(paths.processLog, "a");
  const entryPoint = fileURLToPath(import.meta.url);
  const args = [entryPoint, "resume", runId, "--project", project.id];
  const child = spawnDetached(process.execPath, args, { cwd: project.root, logFd: log.fd });
  await log.close();
  child.unref();

  let exited = false;
  child.once("exit", () => {
    exited = true;
  });
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (!exited && Date.now() < deadline) {
    if ((await readLockHolder(paths.lock)) === child.pid) return readState(project, runId);
    await sleep(POLL_INTERVAL_MS);
  }
  const state = await readState(project, runId);
  if (state.status === "running") {
    throw new Error(`The background run did not start: see ${paths.processLog}`);
  }
  return state;
}

async function stopRun(project: ProjectPaths, runId: string): Promise<RunState> {
  const { lock } = runPaths(project, runId);
  const pid = await readLockHolder(lock);
  if (pid === null) throw new Error(`Run ${runId} is not running`);
  process.kill(pid, "SIGTERM");
  const deadline = Date.now() + STOP_TIMEOUT_MS;
  while ((await readLockHolder(lock)) !== null) {
    if (Date.now() >= deadline) throw new Error(`Run ${runId} is still running (pid ${pid})`);
    await sleep(POLL_INTERVAL_MS);
  }
  return readState(project, runId);
}

async function reportFinished(project: ProjectPaths, state: RunState, flags: Flags) {
  print(flags.json, await describeRun(project, state), renderRun);
  return state.status === "succeeded" ? ExitCode.success : ExitCode.failure;
}

async function reportDetached(project: ProjectPaths, state: RunState, flags: Flags) {
  const view = await describeRun(project, state);
  print(flags.json, view, (run) => `${renderRun(run)}\nFollow it with: factory status ${run.id}`);
  return ExitCode.success;
}

async function describeRun(project: ProjectPaths, state: RunState): Promise<RunView> {
  const paths = runPaths(project, state.id);
  return {
    ...state,
    project: project.id,
    branch: paths.branch,
    worktree: paths.worktree,
    directory: paths.root,
    pid: await readLockHolder(paths.lock),
  };
}

function renderRun(run: RunView): string {
  const lines = [
    `${run.id}  ${run.status}  (project ${run.project})`,
    `task:      ${run.task}`,
    `progress:  iteration ${run.iteration} · step ${run.step}`,
    `branch:    ${run.branch}`,
    `worktree:  ${run.worktree}`,
    `logs:      ${run.directory}`,
  ];
  if (run.pid !== null) lines.push(`process:   ${run.pid}`);
  if (run.lastCommit !== null) lines.push(`commit:    ${run.lastCommit}`);
  if (run.error !== null) lines.push(`error:     ${run.error}`);
  if (run.feedback !== null) lines.push("feedback:", indent(run.feedback));
  return lines.join("\n");
}

function renderRunList(runs: readonly RunView[]): string {
  if (runs.length === 0) return "No runs yet.";
  return runs
    .map((run) =>
      [
        run.id,
        run.project,
        run.status.padEnd(11),
        `#${run.iteration}`,
        run.step.padEnd(8),
        run.task,
      ].join("  "),
    )
    .join("\n");
}

function indent(text: string): string {
  return text
    .split("\n")
    .map((line) => `  ${line}`)
    .join("\n");
}

function print<T>(json: boolean, data: T, render: (data: T) => string) {
  const text = json ? JSON.stringify(data, null, 2) : render(data);
  process.stdout.write(`${text}\n`);
}

for (const stream of [process.stdout, process.stderr]) {
  stream.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code !== "EPIPE") throw error;
  });
}

process.exitCode = await main(process.argv.slice(2));
