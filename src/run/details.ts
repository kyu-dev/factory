import type { Step } from "../factory/factory.ts";
import { parseFactory } from "../factory/parse.ts";
import { readTextIfExists } from "../infra/fs.ts";
import type { RunPaths } from "../project/paths.ts";
import type { RecordedRunEvent, StepOutcomeKind } from "./events.ts";
import { readRunEvents, type RunLocation } from "./run-store.ts";
import type { RunState } from "./state.ts";
import { summarizeRun, type RunSummary } from "./summary.ts";

type FailureAction = "retry" | "goto";

export interface FlowStepDetails {
  id: string;
  kind: Step["kind"];
  agent: string | null;
  verdict: boolean | null;
  commands: readonly string[] | null;
  onFail: { action: FailureAction; target: string; max: number } | null;
}

export interface SetupDetails {
  startedAt: string;
  finishedAt: string | null;
  ok: boolean | null;
}

export interface ExecutionDetails {
  sequence: number;
  stepId: string;
  kind: Step["kind"];
  startedAt: string;
  finishedAt: string | null;
  outcome: StepOutcomeKind | null;
  summary: string | null;
  directory: string;
  failure: { action: FailureAction; target: string; failures: number; max: number } | null;
  commit: string | null;
}

export interface RunDetails extends RunSummary {
  flow: FlowStepDetails[] | null;
  setup: SetupDetails | null;
  executions: ExecutionDetails[];
}

export async function detailRun(location: RunLocation, state: RunState): Promise<RunDetails> {
  const events = await readRunEvents(location.run);
  return {
    ...(await summarizeRun(location, state)),
    flow: await readRunFlow(location.run),
    setup: describeSetup(events),
    executions: listExecutions(events),
  };
}

async function readRunFlow(run: RunPaths): Promise<FlowStepDetails[] | null> {
  const source = await readTextIfExists(run.factorySnapshot);
  const flow = source === null ? undefined : parseFactory(source).factory?.flow;
  return flow?.map((step) => describeStep(step, flow)) ?? null;
}

function describeStep(step: Step, flow: readonly Step[]): FlowStepDetails {
  const { onFail } = step;
  return {
    id: step.id,
    kind: step.kind,
    agent: step.kind === "agent" ? step.agent.name : null,
    verdict: step.kind === "agent" ? step.agent.verdict : null,
    commands: step.kind === "gate" ? step.commands : null,
    onFail:
      onFail === null
        ? null
        : {
            action: onFail.kind,
            target: onFail.kind === "retry" ? step.id : flow[onFail.stepIndex]!.id,
            max: onFail.max,
          },
  };
}

function describeSetup(events: readonly RecordedRunEvent[]): SetupDetails | null {
  let setup: SetupDetails | null = null;
  for (const event of events) {
    if (event.type === "setup_started") {
      setup = { startedAt: event.at, finishedAt: null, ok: null };
    } else if (event.type === "setup_finished" && setup !== null) {
      setup.finishedAt = event.at;
      setup.ok = event.ok;
    }
  }
  return setup;
}

function listExecutions(events: readonly RecordedRunEvent[]): ExecutionDetails[] {
  const executions: ExecutionDetails[] = [];
  for (const event of events) {
    if (event.type === "step_started") {
      executions.push({
        sequence: event.execution,
        stepId: event.stepId,
        kind: event.kind,
        startedAt: event.at,
        finishedAt: null,
        outcome: null,
        summary: null,
        directory: event.directory,
        failure: null,
        commit: null,
      });
      continue;
    }
    const current = executions.at(-1);
    if (current === undefined || !("stepId" in event) || event.stepId !== current.stepId) {
      continue;
    }
    if (event.type === "step_finished") {
      current.finishedAt = event.at;
      current.outcome = event.outcome;
      current.summary = event.summary;
    } else if (event.type === "failure_handled") {
      current.failure = { action: event.action, target: event.target, failures: event.failures, max: event.max };
    } else if (event.type === "checkpoint") {
      current.commit = event.commit;
    }
  }
  return executions;
}
