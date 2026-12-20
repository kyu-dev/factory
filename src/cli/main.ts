import { readFileSync } from "node:fs";
import { Command, CommanderError, InvalidArgumentError, Option } from "commander";
import { z } from "zod";
import { FactoryError } from "../errors.ts";
import { HARNESS_NAMES, type HarnessRegistry } from "../harness/harness.ts";
import { createHarnessRegistry } from "../harness/registry.ts";
import { resolveFactoryHome } from "../project/paths.ts";
import { initCommand, validateCommand, type InitCommandOptions, type ProjectSelectionOptions } from "./commands/project.ts";
import {
  abandonCommand,
  cleanCommand,
  resumeCommand,
  runCommand,
  runsCommand,
  statusCommand,
  stopCommand,
  type ResumeCommandOptions,
  type RunCommandOptions,
  type RunsCommandOptions,
  type StatusCommandOptions,
  type StopCommandOptions,
} from "./commands/runs.ts";
import type { CommandContext, CommandRunner } from "./context.ts";
import { ExitCode, type ExitCodeValue } from "./exit-codes.ts";
import { Output, type Streams } from "./output.ts";

const DEFAULT_STOP_TIMEOUT_SECONDS = 30;

export interface MainDependencies {
  argv: readonly string[];
  env: NodeJS.ProcessEnv;
  cwd: string;
  streams: Streams;
  entryPoint: string;
  harnesses?: HarnessRegistry;
  clock?: () => Date;
}

export async function main(dependencies: MainDependencies): Promise<ExitCodeValue> {
  const output = new Output(wantsJson(dependencies.argv.slice(2)), dependencies.streams);
  const context: CommandContext = {
    output,
    home: resolveFactoryHome(dependencies.env),
    cwd: dependencies.cwd,
    env: dependencies.env,
    harnesses: dependencies.harnesses ?? createHarnessRegistry(),
    entryPoint: dependencies.entryPoint,
    clock: dependencies.clock ?? (() => new Date()),
  };

  let exitCode: ExitCodeValue = ExitCode.success;
  const runCommandHandler: CommandRunner = async (handler) => {
    exitCode = await handler(context);
  };

  try {
    await buildProgram(runCommandHandler, dependencies.streams).parseAsync([...dependencies.argv]);
    return exitCode;
  } catch (error) {
    if (error instanceof CommanderError) {
      return handleCommanderError(error, output);
    }
    return output.failure(error);
  }
}

function buildProgram(run: CommandRunner, streams: Streams): Command {
  const program = new Command()
    .name("factory")
    .description("Run software factories on top of coding harnesses such as Claude Code and Pi.")
    .version(readVersion())
    .option("--json", "print a single JSON document on stdout")
    .exitOverride()
    .configureOutput({
      writeOut: streams.stdout,
      writeErr: streams.stderr,
      outputError: () => undefined,
    });
  registerProjectCommands(program, run);
  registerLaunchCommands(program, run);
  registerInspectionCommands(program, run);
  registerControlCommands(program, run);
  return program;
}

function harnessOption(): Option {
  return new Option("--harness <name>", "harness of the agents").choices(HARNESS_NAMES).default(HARNESS_NAMES[0]);
}

function projectOption(): Option {
  return new Option("--project <id>", "project id (defaults to the project of the current repository)");
}

function registerProjectCommands(program: Command, run: CommandRunner): void {
  program
    .command("init")
    .description("create the project of the current repository in ~/.factory/projects")
    .option("--id <id>", "project id (defaults to the repository name)")
    .addOption(harnessOption())
    .action((options: InitCommandOptions) => run((context) => initCommand(context, options)));

  program
    .command("validate")
    .description("check project.json and report precise errors")
    .addOption(projectOption())
    .action((options: ProjectSelectionOptions) => run((context) => validateCommand(context, options)));
}

function registerLaunchCommands(program: Command, run: CommandRunner): void {
  program
    .command("run")
    .description("start a run of the factory on a task")
    .argument("<task>", "what to build; may point to a spec, e.g. \"implement memory/spec.md\"")
    .addOption(projectOption())
    .option("--detach", "run in the background and print the run id immediately")
    .action((task: string, options: RunCommandOptions) => run((context) => runCommand(context, task, options)));

  program
    .command("resume")
    .description("resume an interrupted or failed run")
    .argument("<run-id>")
    .option("--detach", "resume in the background")
    .action((runId: string, options: ResumeCommandOptions) => run((context) => resumeCommand(context, runId, options)));
}

function registerInspectionCommands(program: Command, run: CommandRunner): void {
  program
    .command("status")
    .description("show the state of a run (defaults to the latest run of the project)")
    .argument("[run-id]")
    .addOption(projectOption())
    .action((runId: string | undefined, options: StatusCommandOptions) =>
      run((context) => statusCommand(context, runId, options)),
    );

  program
    .command("runs")
    .description("list the runs of the project")
    .addOption(projectOption())
    .option("--all", "list the runs of every project")
    .option("--limit <count>", "maximum number of runs", parsePositiveInteger)
    .action((options: RunsCommandOptions) => run((context) => runsCommand(context, options)));
}

function registerControlCommands(program: Command, run: CommandRunner): void {
  program
    .command("stop")
    .description("interrupt a running run; it can be resumed later")
    .argument("<run-id>")
    .option("--timeout <seconds>", "how long to wait for the run to stop", parsePositiveInteger, DEFAULT_STOP_TIMEOUT_SECONDS)
    .action((runId: string, options: StopCommandOptions) => run((context) => stopCommand(context, runId, options)));

  program
    .command("abandon")
    .description("mark a run as abandoned so that it is never resumed")
    .argument("<run-id>")
    .action((runId: string) => run((context) => abandonCommand(context, runId)));

  program
    .command("clean")
    .description("remove the worktree and the branch of a succeeded or abandoned run; its history stays")
    .argument("<run-id>")
    .action((runId: string) => run((context) => cleanCommand(context, runId)));
}

function handleCommanderError(error: CommanderError, output: Output): ExitCodeValue {
  if (error.exitCode === 0) {
    return ExitCode.success;
  }
  if (error.code === "commander.help") {
    return ExitCode.usage;
  }
  return output.failure(new FactoryError("USAGE", error.message.replace(/^error: /, "")));
}

function parsePositiveInteger(value: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new InvalidArgumentError("must be a positive integer");
  }
  return parsed;
}

function wantsJson(args: readonly string[]): boolean {
  const end = args.indexOf("--");
  return (end === -1 ? args : args.slice(0, end)).includes("--json");
}

function readVersion(): string {
  const packageJson = readFileSync(new URL("../../package.json", import.meta.url), "utf8");
  return z.object({ version: z.string() }).parse(JSON.parse(packageJson)).version;
}
