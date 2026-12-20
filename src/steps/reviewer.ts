import { rm } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { readJsonFile } from "../infra/fs.js";
import { restoreWorktree, snapshotWorktree } from "../infra/git.js";
import { type AgentRun, buildPrompt, invokeAgent, workspaceRules } from "./agent.js";

const findingSchema = z.object({
  file: z.string().trim().min(1),
  issue: z.string().trim().min(1),
  line: z.int().positive().optional(),
});

const verdictSchema = z
  .object({
    pass: z.boolean(),
    findings: z.array(findingSchema).default([]),
  })
  .refine((verdict) => verdict.pass || verdict.findings.length > 0, {
    message: "must list at least one finding when pass is false",
    path: ["findings"],
  });

type Verdict = z.output<typeof verdictSchema>;
type Finding = z.output<typeof findingSchema>;
type VerdictReading = { ok: true; verdict: Verdict } | { ok: false; problem: string };

export type ReviewResult =
  { kind: "accepted" } | { kind: "rejected"; feedback: string } | { kind: "error"; error: string };

const VERDICT_EXAMPLE =
  '{ "pass": false, "findings": [{ "file": "src/x.ts", "line": 42, "issue": "..." }] }';

const VERDICT_RULES =
  '"pass" is true only if the work fully meets the task. When it is false, "findings" lists every problem, each with "file" (relative to the repository root), "issue" and an optional "line".';

export async function runReviewer(agent: AgentRun): Promise<ReviewResult> {
  const verdictFile = path.join(agent.directory, "verdict.json");
  await rm(verdictFile, { force: true });
  const snapshot = await snapshotWorktree(agent.worktree);
  try {
    const review = await invokeAgent(agent, "reviewer", reviewerPrompt(agent, verdictFile));
    if (!review.ok) return { kind: "error", error: `reviewer failed: ${review.error}` };

    let reading = await readVerdict(verdictFile);
    if (!reading.ok) {
      const repair = await invokeAgent(
        agent,
        "verdict-repair",
        verdictRepairPrompt(verdictFile, reading.problem),
      );
      if (!repair.ok) return { kind: "error", error: `verdict repair failed: ${repair.error}` };
      reading = await readVerdict(verdictFile);
      if (!reading.ok) return { kind: "error", error: `no valid verdict: ${reading.problem}` };
    }

    if (reading.verdict.pass) return { kind: "accepted" };
    return { kind: "rejected", feedback: findingsFeedback(reading.verdict.findings) };
  } finally {
    await restoreWorktree(agent.worktree, snapshot);
  }
}

export function findingsFeedback(findings: readonly Finding[]): string {
  const lines = findings.map(({ file, line, issue }) => {
    const location = line === undefined ? file : `${file}:${line}`;
    return `- ${location}: ${issue}`;
  });
  return ["The reviewer rejected the work:", ...lines].join("\n");
}

function reviewerPrompt(agent: AgentRun, verdictFile: string): string {
  return buildPrompt({
    role: [
      "You are the reviewer of a software factory. Review the changes made for the task below.",
      "Check that they are correct, complete, safe, tested and consistent with the codebase.",
    ].join("\n"),
    task: agent.task,
    rules: [
      ...workspaceRules(agent),
      "You judge the work, you do not change it: never modify a file of the worktree, report every problem as a finding instead.",
      `The factory reads your verdict only from the file ${verdictFile}, not from your messages. Write it there as JSON before you finish, for example: ${VERDICT_EXAMPLE}`,
      VERDICT_RULES,
    ],
  });
}

function verdictRepairPrompt(verdictFile: string, problem: string): string {
  return [
    `The factory could not read your verdict from ${verdictFile}: ${problem}`,
    `Write that file again as JSON, for example: ${VERDICT_EXAMPLE}`,
    VERDICT_RULES,
    "Do not change anything else.",
  ].join("\n\n");
}

async function readVerdict(file: string): Promise<VerdictReading> {
  try {
    return { ok: true, verdict: await readJsonFile(file, verdictSchema) };
  } catch (error) {
    return { ok: false, problem: (error as Error).message };
  }
}
