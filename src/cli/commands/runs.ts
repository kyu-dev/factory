import { setTimeout as sleep } from "node:timers/promises";
import { FactoryError } from "../../errors.ts";
import { loadProjectConfig } from "../../project/config.ts";
import { buildPipeline, type Pipeline } from "../../run/pipeline.ts";
import { signalProcess } from "../../infra/process.ts";
import { runPaths } from "../../project/paths.ts";
import { listProjects, resolveProject } from "../../project/projects.ts";
import { detailRun } from "../../run/details.ts";
import { assertFlowCompatible, assertResumable } from "../../run/executor.ts";
import { abandonRun, assertNotInsideRun, cleanRun } from "../../run/lifecycle.ts";
import { readLiveLockOwner } from "../../run/lock.ts";
import {
  createRun,
  findRun,
  listRunStates,
  readRunState,
  type RunLocation,
  type UnreadableRun,
} from "../../run/run-store.ts";
import type { RunState } from "../../run/state.ts";
import { summarizeRun, toListItem } from "../../run/summary.ts";
import type { CommandContext } from "../context.ts";
import { ExitCode, exitCodeForRunStatus, type ExitCodeValue } from "../exit-codes.ts";
import { launchDetached, runInForeground } from "../launch.ts";
import { renderRunList, renderRunSummary } from "../render.ts";

const STOP_POLL_INTERVAL_MS = 200;


export interface RunCommandOptions {
  project?: string;
  detach?: boolean;
}

export async function runCommand(context: CommandContext, task: string, options: RunCommandOptions): Promise<ExitCodeValue> {
  assertNotInsideRun(context.env);
  if (task.trim() === "") {
    throw new FactoryError("USAGE", "The task must not be empty");
  }
  const project = await resolveProject(context.home, { projectId: options.project, cwd: context.cwd });
  const pipeline = buildPipeline(await loadProjectConfig(project.config, context.harnesses, context.env));
  const location = await createRun(project, pipeline, task, context.clock());
  return startRun(context, location, pipeline, options.detach === true);
}

export interface ResumeCommandOptions {
  detach?: boolean;
}

export async function resumeCommand(context: CommandContext, runId: string, options: ResumeCommandOptions): Promise<ExitCodeValue> {
  assertNotInsideRun(context.env);
  const location = await findRun(context.home, runId);
  const state = await readRunState(location.run);
  assertResumable(state);
  const owner = await readLiveLockOwner(location.run);
  if (owner !== null) {
    throw new FactoryError("RUN_LOCKED", `Run ${runId} is already being executed by process ${owner.pid}`, { pid: owner.pid });
  }
  const pipeline = buildPipeline(await loadProjectConfig(location.project.config, context.harnesses, context.env));
  assertFlowCompatible(state, pipeline);
  return startRun(context, location, pipeline, options.detach === true);
}

async function startRun(context: CommandContext, location: RunLocation, pipeline: Pipeline, detach: boolean): Promise<ExitCodeValue> {
  if (detach) {
    await launchDetached(context, location);
    await reportRun(context, location, await readRunState(location.run));
    return ExitCode.success;
  }
  const state = await runInForeground(context, location, pipeline);
  await reportRun(context, location, state);
  return exitCodeForRunStatus(state.status);
}

async function reportRun(context: CommandContext, location: RunLocation, state: RunState): Promise<void> {
  context.output.result(await summarizeRun(location, state), renderRunSummary);
}

export interface StatusCommandOptions {
  project?: string;
}

export async function statusCommand(
  context: CommandContext,
  runId: string | undefined,
  options: StatusCommandOptions,
): Promise<ExitCodeValue> {
  const location = runId === undefined ? await latestRun(context, options.project) : await findRun(context.home, runId);
  context.output.result(await detailRun(location, await readRunState(location.run)), renderRunSummary);
  return ExitCode.success;
}

async function latestRun(context: CommandContext, projectId: string | undefined): Promise<RunLocation> {
  const project = await resolveProject(context.home, { projectId, cwd: context.cwd });
  const latest = (await listRunStates(project)).states[0];
  if (latest === undefined) {
    throw new FactoryError("RUN_NOT_FOUND", `Project ${project.id} has no runs yet`);
  }
  return { project, run: runPaths(project, latest.id) };
}

export interface RunsCommandOptions {
  project?: string;
  all?: boolean;
  limit?: number;
}

export async function runsCommand(context: CommandContext, options: RunsCommandOptions): Promise<ExitCodeValue> {
  const projects = options.all
    ? (await listProjects(context.home)).map((entry) => entry.paths)
    : [await resolveProject(context.home, { projectId: options.project, cwd: context.cwd })];

  const locations: { location: RunLocation; state: RunState }[] = [];
  const unreadable: UnreadableRun[] = [];
  for (const project of projects) {
    const listing = await listRunStates(project);
    unreadable.push(...listing.unreadable);
    for (const state of listing.states) {
      locations.push({ location: { project, run: runPaths(project, state.id) }, state });
    }
  }
  const selected = locations
    .toSorted((left, right) => right.state.createdAt.localeCompare(left.state.createdAt))
    .slice(0, options.limit);
  const runs = await Promise.all(selected.map(({ location, state }) => summarizeRun(location, state).then(toListItem)));
  context.output.result({ runs, unreadable }, (data) => renderRunList(data.runs, data.unreadable));
  return ExitCode.success;
}

export interface StopCommandOptions {
  timeout: number;
}

export async function stopCommand(context: CommandContext, runId: string, options: StopCommandOptions): Promise<ExitCodeValue> {
  const location = await findRun(context.home, runId);
  const owner = await readLiveLockOwner(location.run);
  if (owner === null) {
    throw new FactoryError("RUN_NOT_RUNNING", `Run ${runId} is not running`);
  }
  signalProcess(owner.pid, "SIGTERM");
  const deadline = Date.now() + options.timeout * 1000;
  while ((await readLiveLockOwner(location.run)) !== null) {
    if (Date.now() >= deadline) {
      throw new FactoryError("RUN_LOCKED", `Run ${runId} is still running ${options.timeout}s after SIGTERM (pid ${owner.pid})`, {
        pid: owner.pid,
      });
    }
    await sleep(STOP_POLL_INTERVAL_MS);
  }
  await reportRun(context, location, await readRunState(location.run));
  return ExitCode.success;
}

export async function abandonCommand(context: CommandContext, runId: string): Promise<ExitCodeValue> {
  const location = await findRun(context.home, runId);
  await reportRun(context, location, await abandonRun(location, context.clock()));
  return ExitCode.success;
}

export async function cleanCommand(context: CommandContext, runId: string): Promise<ExitCodeValue> {
  const location = await findRun(context.home, runId);
  await reportRun(context, location, await cleanRun(location, context.clock()));
  return ExitCode.success;
}
