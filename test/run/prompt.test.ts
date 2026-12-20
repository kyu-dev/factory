import { describe, expect, it } from "vitest";
import { buildAgentPrompt, buildVerdictRepairPrompt } from "../../src/run/prompt.ts";
import type { AgentDefinition } from "../../src/run/pipeline.ts";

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
  it("adds the task and the factory rules", () => {
    const prompt = buildAgentPrompt({ ...common, agent: agent("Implement the requested feature") });

    expect(prompt).toContain("Implement the requested feature\n\n## Task\n\nAdd a --verbose flag\n\n## Factory rules");
    expect(prompt).toContain("commit-message.txt");
    expect(prompt).toContain("memory/spec.md");
  });

  it("includes the feedback to address", () => {
    const prompt = buildAgentPrompt({
      ...common,
      agent: agent("Implement the requested feature"),
      feedback: { source: "checks", kind: "gate", body: "npm test failed" },
    });

    expect(prompt).toContain("## Feedback to address\n\nnpm test failed\n\n## Factory rules");
  });

  it("tells the reviewer where to write the verdict and not to edit the worktree", () => {
    const prompt = buildAgentPrompt({
      ...common,
      agent: { ...agent("Review the changes.", true), name: "reviewer" },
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
