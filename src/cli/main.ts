import { parseArgs } from "node:util";
import { prepareRun, resumeRun, startRun } from "../loop.js";
import { loadFactoryConfig, updateFactoryConfig } from "../project/config.js";
import { DEFAULT_FACTORY_HOME, type ProjectPaths } from "../project/paths.js";
import { findRunProject, initProject, listProjects, resolveProject } from "../project/projects.js";
import { listRuns, type RunState, readRun } from "../run/state.js";
import { launchInBackground, runUntilShutdown, stopRun } from "./background.js";
import { describeProject } from "./project-view.js";
import { print, renderConfig, renderProjects, renderRun, renderRunList } from "./render.js";
import { describeRun, listRunViews } from "./run-view.js";

const USAGE = `Usage: factory <command> [options]

Commands:
  init                       create the project of the current repository
  run <task> [--detach]      start a run, e.g. factory run "Implement memory/foo.md"
  resume <run-id> [--detach] resume an interrupted or failed run
  status [run-id]            show a run (default: the latest run of the project)
  runs [--all]               list the runs of the project, or of every project
  stop <run-id>              interrupt a running run; it can be resumed later
  projects                   list every project with its factory.json
  config [--set <json>]      show the project's factory.json, or change it,
                             e.g. --set '{"coder":{"harness":"pi"},"maxIterations":4}'

Options:
  --project <id>  project id (default: the project of the current repository)
  --id <id>       project id to create with init (default: the repository name)
  --detach        run in the background and return immediately
  --all           with runs: list the runs of every project
  --set <json>    with config: the settings to replace (gates, coder, reviewer, maxIterations)
  --json          print one JSON document on stdout
`;

const ExitCode = { success: 0, failure: 1, usage: 2 } as const;

class UsageError extends Error {}

interface CommandLine {
  command: string | undefined;
  operands: readonly string[];
  flags: Flags;
  entryPoint: string;
}

interface Flags {
  json: boolean;
  detach: boolean;
  all: boolean;
  project: string | undefined;
  id: string | undefined;
  set: string | undefined;
}

export async function main(args: readonly string[], entryPoint: string): Promise<number> {
  try {
    return await dispatch({ ...parseCommandLine(args), entryPoint });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (args.includes("--json")) print(true, { error: { message } }, () => "");
    else process.stderr.write(`error: ${message}\n${error instanceof UsageError ? USAGE : ""}`);
    return error instanceof UsageError ? ExitCode.usage : ExitCode.failure;
  }
}

function parseCommandLine(args: readonly string[]): Omit<CommandLine, "entryPoint"> {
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
    set: values.set,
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
      set: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
}

async function dispatch({ command, operands, flags, entryPoint }: CommandLine): Promise<number> {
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
        const { id } = await prepareRun(project, task);
        return reportDetached(project, await launchInBackground(project, id, entryPoint), flags);
      }
      const state = await runUntilShutdown((options) => startRun(project, task, options));
      return reportFinished(project, state, flags);
    }
    case "resume": {
      const runId = requireOperand(operands, "<run-id>");
      const project = await runProject(runId, flags);
      if (flags.detach) {
        return reportDetached(project, await launchInBackground(project, runId, entryPoint), flags);
      }
      const state = await runUntilShutdown((options) => resumeRun(project, runId, options));
      return reportFinished(project, state, flags);
    }
    case "status": {
      const [runId] = operands;
      const project =
        runId === undefined
          ? await resolveProject(DEFAULT_FACTORY_HOME, selection)
          : await runProject(runId, flags);
      const state =
        runId === undefined ? await latestRun(project) : (await readRun(project, runId)).state;
      print(flags.json, await describeRun(project, state), renderRun);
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
      print(flags.json, await describeRun(project, await stopRun(project, runId)), renderRun);
      return ExitCode.success;
    }
    case "projects": {
      const projects = await Promise.all(
        (await listProjects(DEFAULT_FACTORY_HOME)).map(describeProject),
      );
      print(flags.json, { projects }, () => renderProjects(projects));
      return ExitCode.success;
    }
    case "config": {
      const project = await resolveProject(DEFAULT_FACTORY_HOME, selection);
      const config =
        flags.set === undefined
          ? await loadFactoryConfig(project)
          : await updateFactoryConfig(project, parseJsonOption("--set", flags.set));
      print(
        flags.json,
        { project: project.id, file: project.config, config, error: null },
        renderConfig,
      );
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

function parseJsonOption(name: string, value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    throw new UsageError(`${name} must be a JSON object`);
  }
}

function runProject(runId: string, flags: Flags): Promise<ProjectPaths> {
  return flags.project === undefined
    ? findRunProject(DEFAULT_FACTORY_HOME, runId)
    : resolveProject(DEFAULT_FACTORY_HOME, { projectId: flags.project, cwd: process.cwd() });
}

async function latestRun(project: ProjectPaths): Promise<RunState> {
  const [latest] = await listRuns(project);
  if (latest === undefined) throw new Error(`Project ${project.id} has no runs yet`);
  return latest.state;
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
