import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentStep } from "../../factory/factory.ts";
import type { Harness, HarnessResult } from "../../harness/harness.ts";
import { readTextIfExists } from "../../infra/fs.ts";
import { verdictFeedback } from "../feedback.ts";
import { buildAgentPrompt, buildVerdictRepairPrompt } from "../prompt.ts";
import type { AgentSession, Feedback } from "../state.ts";
import { readVerdict, type Verdict } from "../verdict.ts";
import { errored, passed, rejected, type StepOutcome } from "./outcome.ts";

export interface AgentStepInput {
  step: AgentStep;
  harness: Harness;
  task: string;
  feedback: Feedback | null;
  worktree: string;
  baseCommit: string;
  memoryDirectory: string;
  directory: string;
  session: AgentSession;
  env: NodeJS.ProcessEnv;
  signal: AbortSignal;
  onSessionStarted: () => void;
  onCommitMessage: (message: string) => Promise<void>;
}

interface AgentStepPaths {
  additionalDirectories: string[];
  verdictPath: string | null;
  commitMessagePath: string | null;
}

type AgentInvoker = (name: string, prompt: string) => Promise<HarnessResult>;

export async function executeAgentStep(input: AgentStepInput): Promise<StepOutcome> {
  const { step } = input;
  const paths = await prepareAgentDirectory(input);
  const invoke = createAgentInvoker(input, paths);
  const prompt = buildAgentPrompt({
    agent: step.agent,
    task: input.task,
    feedback: input.feedback,
    worktree: input.worktree,
    baseCommit: input.baseCommit,
    memoryDirectory: input.memoryDirectory,
    verdictPath: paths.verdictPath,
    commitMessagePath: paths.commitMessagePath,
  });
  const result = await invoke("agent", prompt);
  await collectCommitMessage(paths.commitMessagePath, input.onCommitMessage);
  if (!result.ok) {
    return errored(step.id, `${step.agent.harness} failed: ${result.error}`);
  }
  if (paths.verdictPath === null) {
    return passed(`agent "${step.agent.name}" finished`);
  }
  return judgeVerdict(step, paths.verdictPath, invoke);
}

async function prepareAgentDirectory(input: AgentStepInput): Promise<AgentStepPaths> {
  const additionalDirectories = [input.directory, input.memoryDirectory];
  for (const additionalDirectory of additionalDirectories) {
    await mkdir(additionalDirectory, { recursive: true });
  }
  const verdictPath = input.step.agent.verdict ? join(input.directory, "verdict.json") : null;
  const commitMessagePath = input.step.agent.verdict ? null : join(input.directory, "commit-message.txt");
  if (verdictPath !== null) {
    await rm(verdictPath, { force: true });
  }
  return { additionalDirectories, verdictPath, commitMessagePath };
}

function createAgentInvoker(input: AgentStepInput, paths: AgentStepPaths): AgentInvoker {
  const { step, directory } = input;
  const { verdictPath } = paths;
  let sessionStarted = input.session.started;
  return async (name, prompt) => {
    await writeFile(join(directory, `${name}.prompt.md`), prompt, "utf8");
    const result = await input.harness.invoke({
      prompt,
      cwd: input.worktree,
      session: { id: input.session.id, resume: sessionStarted },
      model: step.agent.model,
      extraArgs: step.agent.args,
      additionalDirectories: paths.additionalDirectories,
      env: verdictPath === null ? input.env : { ...input.env, FACTORY_VERDICT_PATH: verdictPath },
      logs: { events: join(directory, `${name}.events.jsonl`), stderr: join(directory, `${name}.stderr.log`) },
      signal: input.signal,
      timeoutMs: step.timeoutMs,
      onSessionStarted: () => {
        if (!sessionStarted) {
          sessionStarted = true;
          input.onSessionStarted();
        }
      },
    });
    if (result.ok) {
      await writeFile(join(directory, `${name}.output.md`), result.output, "utf8");
    }
    return result;
  };
}

async function collectCommitMessage(
  path: string | null,
  onCommitMessage: (message: string) => Promise<void>,
): Promise<void> {
  if (path === null) {
    return;
  }
  const message = (await readTextIfExists(path))?.trim() ?? "";
  if (message !== "") {
    await onCommitMessage(message);
  }
}

async function judgeVerdict(step: AgentStep, verdictPath: string, invoke: AgentInvoker): Promise<StepOutcome> {
  let reading = await readVerdict(verdictPath);
  if (!reading.ok) {
    const repair = await invoke("verdict-repair", buildVerdictRepairPrompt(verdictPath, reading.problem));
    if (!repair.ok) {
      return errored(step.id, `${step.agent.harness} failed while repairing its verdict: ${repair.error}`);
    }
    reading = await readVerdict(verdictPath);
    if (!reading.ok) {
      return errored(step.id, `agent "${step.agent.name}" wrote no valid verdict to ${verdictPath}: ${reading.problem}`);
    }
  }
  return verdictOutcome(step, reading.verdict);
}

function verdictOutcome(step: AgentStep, verdict: Verdict): StepOutcome {
  if (verdict.pass) {
    return passed(`agent "${step.agent.name}" approved`);
  }
  return rejected(
    `agent "${step.agent.name}" rejected with ${verdict.findings.length} finding(s)`,
    verdictFeedback(step.id, step.agent.name, verdict.findings),
  );
}
