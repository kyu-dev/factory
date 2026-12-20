import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Harness, HarnessResult } from "../../harness/harness.js";

export interface AgentOptions {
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

export interface PromptSections {
  role: string;
  feedback?: string | null;
  rules: readonly string[];
}

export class Agent {
  readonly task: string;
  readonly worktree: string;
  readonly directory: string;
  private readonly options: AgentOptions;

  constructor(options: AgentOptions) {
    this.options = options;
    this.task = options.task;
    this.worktree = options.worktree;
    this.directory = options.directory;
  }

  async invoke(name: string, prompt: string): Promise<HarnessResult> {
    const { harness, model, memoryDirectory, sessionId, signal } = this.options;
    await mkdir(this.directory, { recursive: true });
    await writeFile(path.join(this.directory, `${name}.prompt.md`), prompt);
    return harness.invoke({
      prompt,
      cwd: this.worktree,
      model,
      session: { id: sessionId, resume: this.options.isSessionStarted() },
      additionalDirectories: [this.directory, memoryDirectory],
      logs: {
        events: path.join(this.directory, `${name}.events.jsonl`),
        stderr: path.join(this.directory, `${name}.stderr.log`),
      },
      signal,
      onSessionStarted: this.options.onSessionStarted,
    });
  }

  prompt({ role, feedback, rules }: PromptSections): string {
    const parts = [role, `## Task\n\n${this.task.trim()}`];
    if (feedback) parts.push(`## Feedback to address\n\n${feedback.trim()}`);
    const allRules = [...this.workspaceRules(), ...rules];
    parts.push(`## Factory rules\n\n${allRules.map((rule) => `- ${rule}`).join("\n")}`);
    return `${parts.join("\n\n")}\n`;
  }

  private workspaceRules(): string[] {
    const { baseCommit, memoryDirectory } = this.options;
    return [
      `You work in an isolated git worktree: ${this.worktree}.`,
      `The changes of this run are \`git diff ${baseCommit}\` plus the untracked files listed by \`git status\`.`,
      `The project memory (specs, notes) is ${memoryDirectory}: a path like memory/spec.md in the task is a file of that directory.`,
      "Never commit, push, create branches or tags, stash or rewrite git history: the factory commits the work itself.",
    ];
  }
}
