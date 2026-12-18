import type { AgentDefinition } from "../factory/factory.ts";
import { renderTemplate, usesVariable } from "../factory/template.ts";
import type { Feedback } from "./state.ts";
import { VERDICT_EXAMPLE } from "./verdict.ts";

export interface AgentPromptInput {
  agent: AgentDefinition;
  task: string;
  feedback: Feedback | null;
  worktree: string;
  baseCommit: string;
  memoryDirectory: string;
  verdictPath: string | null;
  commitMessagePath: string | null;
}

const VERDICT_RULES =
  '"pass" is a boolean, true only if the work fully meets the task. When it is false, "findings" must list every problem, each with "file" (relative to the repository root), "issue" and an optional "line".';

export function buildAgentPrompt(input: AgentPromptInput): string {
  const sections = [renderTemplate(input.agent.prompt, { task: input.task }).trim()];
  if (!usesVariable(input.agent.prompt, "task")) {
    sections.push(`## Task\n\n${input.task.trim()}`);
  }
  if (input.feedback !== null) {
    sections.push(`## Feedback to address\n\n${input.feedback.body.trim()}`);
  }
  sections.push(factoryRules(input));
  return `${sections.join("\n\n")}\n`;
}

export function buildVerdictRepairPrompt(verdictPath: string, problem: string): string {
  return [
    `The factory could not read your verdict from ${verdictPath}: ${problem}.`,
    `Write that file again as JSON, for example: ${VERDICT_EXAMPLE}`,
    VERDICT_RULES,
    "Do not change anything else.",
  ].join("\n\n");
}

function factoryRules(input: AgentPromptInput): string {
  const rules = [
    `You are the "${input.agent.name}" agent of a software factory, working in an isolated git worktree: ${input.worktree}.`,
    `The changes made during this run are \`git diff ${input.baseCommit}\` plus the new files listed by \`git status\`.`,
    `The project memory (specs, context, notes) is the directory ${input.memoryDirectory}: a path like memory/spec.md in the task or in your instructions is a file of that directory.`,
    "Never commit, push, create branches or tags, stash, or rewrite git history: the factory commits the work itself.",
  ];
  if (input.commitMessagePath !== null) {
    rules.push(
      `Before you finish, write a commit message describing all uncommitted changes of the worktree to the file ${input.commitMessagePath}: a subject line, then an optional body after a blank line. Follow the conventions of the repository (\`git log\`) unless your instructions say otherwise.`,
    );
  }
  if (input.verdictPath !== null) {
    rules.push(
      "You judge the work, you do not change it: never modify a file of the worktree, report every problem as a finding instead.",
      `The factory reads your verdict only from the file ${input.verdictPath}, not from your messages. Write it there as JSON before you finish, for example: ${VERDICT_EXAMPLE}`,
      VERDICT_RULES,
    );
  }
  return `## Factory rules\n\n${rules.map((rule) => `- ${rule}`).join("\n")}`;
}
