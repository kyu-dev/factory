import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Harness, HarnessResult } from "../harness/harness.js";

export interface AgentRun {
  harness: Harness;
  model: string | undefined;
  task: string;
  worktree: string;
  baseCommit: string;
  memoryDirectory: string;
  directory: string;
  sessionId: string;
  isSessionStarted: () => boolean;
  onSessionStarted: () => void;
  signal: AbortSignal;
}

export async function invokeAgent(
  agent: AgentRun,
  name: string,
  prompt: string,
): Promise<HarnessResult> {
  await mkdir(agent.directory, { recursive: true });
  await writeFile(path.join(agent.directory, `${name}.prompt.md`), prompt);
  return agent.harness.invoke({
    prompt,
    cwd: agent.worktree,
    model: agent.model,
    session: { id: agent.sessionId, resume: agent.isSessionStarted() },
    additionalDirectories: [agent.directory, agent.memoryDirectory],
    logs: {
      events: path.join(agent.directory, `${name}.events.jsonl`),
      stderr: path.join(agent.directory, `${name}.stderr.log`),
    },
    signal: agent.signal,
    onSessionStarted: agent.onSessionStarted,
  });
}

export function buildPrompt(sections: {
  role: string;
  task: string;
  feedback?: string | null;
  rules: readonly string[];
}): string {
  const parts = [sections.role, `## Task\n\n${sections.task.trim()}`];
  if (sections.feedback) parts.push(`## Feedback to address\n\n${sections.feedback.trim()}`);
  parts.push(`## Factory rules\n\n${sections.rules.map((rule) => `- ${rule}`).join("\n")}`);
  return `${parts.join("\n\n")}\n`;
}

export function workspaceRules(agent: AgentRun): string[] {
  return [
    `You work in an isolated git worktree: ${agent.worktree}.`,
    `The changes of this run are \`git diff ${agent.baseCommit}\` plus the untracked files listed by \`git status\`.`,
    `The project memory (specs, notes) is ${agent.memoryDirectory}: a path like memory/spec.md in the task is a file of that directory.`,
    "Never commit, push, create branches or tags, stash or rewrite git history: the factory commits the work itself.",
  ];
}
