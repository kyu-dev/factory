import path from "node:path";
import type { HarnessResult } from "../../harness/harness.js";
import type { Agent } from "./agent.js";

export function commitMessageFile(directory: string): string {
  return path.join(directory, "commit-message.txt");
}

export function runCoder(agent: Agent, feedback: string | null): Promise<HarnessResult> {
  const prompt = agent.prompt({
    role: [
      "You are the coder of a software factory. Implement the task below in the repository.",
      "Follow the conventions of the codebase and add or update tests for the behavior you change.",
    ].join("\n"),
    feedback,
    rules: [
      `Before you finish, write a commit message describing all uncommitted changes of the worktree to the file ${commitMessageFile(agent.directory)}: a subject line, then an optional body after a blank line. Follow the conventions of the repository (\`git log\`).`,
    ],
  });
  return agent.invoke("coder", prompt);
}
