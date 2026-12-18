import { describe, expect, it } from "vitest";
import type { AgentDefinition } from "../../src/factory/factory.ts";
import { buildAgentPrompt, buildVerdictRepairPrompt } from "../../src/run/prompt.ts";

function agent(prompt: string, verdict = false): AgentDefinition {
  return { name: "coder", harness: "claude-code", prompt, verdict, model: null, args: [] };
}

const common = {
  task: "Add a --verbose flag",
  worktree: "/w",
  baseCommit: "abc123",
  memoryDirectory: "/home/.factory/projects/demo/memory",
  verdictPath: null,
  commitMessagePath: "/runs/1/commit-message.txt",
  feedback: null,
};

describe("buildAgentPrompt", () => {
  it("substitutes {{task}} and adds the factory rules", () => {
    const prompt = buildAgentPrompt({ ...common, agent: agent("Implement: {{ task }}") });

    expect(prompt).toBe(
      [
        "Implement: Add a --verbose flag",
        "",
        "## Factory rules",
        "",
        '- You are the "coder" agent of a software factory, working in an isolated git worktree: /w.',
        "- The changes made during this run are `git diff abc123` plus the new files listed by `git status`.",
        "- The project memory (specs, context, notes) is the directory /home/.factory/projects/demo/memory: a path like memory/spec.md in the task or in your instructions is a file of that directory.",
        "- Never commit, push, create branches or tags, stash, or rewrite git history: the factory commits the work itself.",
        "- Before you finish, write a commit message describing all uncommitted changes of the worktree to the file /runs/1/commit-message.txt: a subject line, then an optional body after a blank line. Follow the conventions of the repository (`git log`) unless your instructions say otherwise.",
        "",
      ].join("\n"),
    );
  });

  it("appends the task when the prompt does not reference it", () => {
    const prompt = buildAgentPrompt({ ...common, agent: agent("Implement the requested feature") });

    expect(prompt).toContain("Implement the requested feature\n\n## Task\n\nAdd a --verbose flag\n\n## Factory rules");
  });

  it("includes the feedback to address", () => {
    const prompt = buildAgentPrompt({
      ...common,
      agent: agent("{{task}}"),
      feedback: { source: "gate", kind: "gate", body: "npm test failed" },
    });

    expect(prompt).toContain("## Feedback to address\n\nnpm test failed\n\n## Factory rules");
  });

  it("tells judges where to write their verdict", () => {
    const prompt = buildAgentPrompt({
      ...common,
      agent: agent("Review {{task}}", true),
      verdictPath: "/runs/1/verdict.json",
      commitMessagePath: null,
    });

    expect(prompt).toContain("never modify a file of the worktree, report every problem as a finding instead");
    expect(prompt).toContain("The factory reads your verdict only from the file /runs/1/verdict.json");
    expect(prompt).toContain('"findings" must list every problem');
    expect(prompt).not.toContain("commit message");
  });
});

describe("buildVerdictRepairPrompt", () => {
  it("explains the problem and the expected format", () => {
    const prompt = buildVerdictRepairPrompt("/runs/1/verdict.json", "the file does not exist");

    expect(prompt).toContain("The factory could not read your verdict from /runs/1/verdict.json: the file does not exist.");
    expect(prompt).toContain('{ "pass": false, "findings"');
  });
});
