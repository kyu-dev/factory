import { randomBytes } from "node:crypto";

export function generateRunId(now: Date): string {
  const iso = now.toISOString();
  const date = iso.slice(0, 10).replaceAll("-", "");
  const time = iso.slice(11, 19).replaceAll(":", "");
  return `${date}-${time}-${randomBytes(2).toString("hex")}`;
}

const FALLBACK_COMMIT_MESSAGE = "factory: checkpoint";

export function checkpointCommitMessage(input: { message: string | null; runId: string; stepId: string }): string {
  const trailers = [`Factory-Run: ${input.runId}`, `Factory-Step: ${input.stepId}`].join("\n");
  return `${input.message ?? FALLBACK_COMMIT_MESSAGE}\n\n${trailers}\n`;
}
