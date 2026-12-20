import path from "node:path";
import type { HarnessResult } from "../harness/harness.js";
import { type AgentRun, buildPrompt, invokeAgent, workspaceRules } from "./agent.js";

export function commitMessageFile(directory: string): string {
  return path.join(directory, "commit-message.txt");
}

export function runCoder(agent: AgentRun, feedback: string | null): Promise<HarnessResult> {
  const prompt = buildPrompt({
    role: [
      "You are the coder of a software factory. Implement the task below in the repository.",
      "Follow the conventions of the codebase and add or update tests for the behavior you change.",
    ].join("\n"),
    task: agent.task,
    feedback,
    rules: [
      ...workspaceRules(agent),
      `Before you finish, write a commit message describing all uncommitted changes of the worktree to the file ${commitMessageFile(agent.directory)}: a subject line, then an optional body after a blank line. Follow the conventions of the repository (\`git log\`).`,
    ],
  });
  return invokeAgent(agent, "coder", prompt);
}
