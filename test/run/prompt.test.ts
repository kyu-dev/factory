import { describe, expect, it } from "vitest";
import { parseProjectConfig } from "../../src/project/config.ts";
import { buildAgentPrompt, buildVerdictRepairPrompt } from "../../src/run/prompt.ts";
import { buildPipeline, CODER_PROMPT, REVIEWER_PROMPT, type AgentDefinition } from "../../src/run/pipeline.ts";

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

describe("project instructions", () => {
  const base = {
    project: "/repo",
    setup: [],
    checks: ["npm test"],
    coder: { harness: "claude-code" },
    reviewer: { harness: "pi" },
  };

  function promptFor(project: Record<string, unknown>, stepId: string): string {
    const parsed = parseProjectConfig(JSON.stringify({ ...base, ...project }));
    const step = buildPipeline(parsed.config!).steps.find((item) => item.id === stepId);
    if (step === undefined || step.kind !== "agent") {
      throw new Error(stepId);
    }
    return buildAgentPrompt({ ...common, agent: step.agent });
  }

  it("places them under the heading, after the built-in prompt and before the task", () => {
    const project = {
      coder: { harness: "claude-code", instructions: "Use the grilling skill." },
      reviewer: { harness: "pi", instructions: "Block on missing tests." },
    };

    expect(promptFor(project, "coder")).toContain(
      `${CODER_PROMPT}\n\n## Project instructions\n\nUse the grilling skill.\n\n## Task\n\nAdd a --verbose flag`,
    );
    expect(promptFor(project, "reviewer")).toContain(
      `${REVIEWER_PROMPT}\n\n## Project instructions\n\nBlock on missing tests.\n\n## Task\n\nAdd a --verbose flag`,
    );
  });

  it("adds no heading when instructions are absent", () => {
    expect(promptFor({}, "coder")).toContain(`${CODER_PROMPT}\n\n## Task\n`);
    expect(promptFor({}, "coder")).not.toContain("## Project instructions");
    expect(promptFor({}, "reviewer")).toContain(`${REVIEWER_PROMPT}\n\n## Task\n`);
    expect(promptFor({}, "reviewer")).not.toContain("## Project instructions");
  });
});

describe("buildVerdictRepairPrompt", () => {
  it("explains the problem and the expected format", () => {
    const prompt = buildVerdictRepairPrompt("/runs/1/verdict.json", "the file does not exist");

    expect(prompt).toContain("The factory could not read your verdict from /runs/1/verdict.json: the file does not exist.");
    expect(prompt).toContain('{ "pass": false, "findings"');
  });
});
