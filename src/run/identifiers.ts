import { randomBytes } from "node:crypto";

export function generateRunId(now: Date): string {
  const iso = now.toISOString();
  const date = iso.slice(0, 10).replaceAll("-", "");
  const time = iso.slice(11, 19).replaceAll(":", "");
  return `${date}-${time}-${randomBytes(2).toString("hex")}`;
}

const MAX_SUBJECT_LENGTH = 72;
const SUBJECT_PREFIX = "factory: ";

export function checkpointCommitMessage(input: {
  task: string;
  runId: string;
  stepId: string;
  commands: readonly string[];
}): string {
  const subject = `${SUBJECT_PREFIX}${summarize(input.task, MAX_SUBJECT_LENGTH - SUBJECT_PREFIX.length)}`;
  const body = `Gate "${input.stepId}" passed: ${input.commands.join(", ")}`;
  const trailers = [`Factory-Run: ${input.runId}`, `Factory-Step: ${input.stepId}`].join("\n");
  return `${subject}\n\n${body}\n\n${trailers}\n`;
}

function summarize(text: string, maxLength: number): string {
  const firstLine = text.split("\n").find((line) => line.trim() !== "") ?? "";
  const collapsed = firstLine.replace(/\s+/g, " ").trim();
  if (collapsed === "") {
    return "checkpoint";
  }
  return collapsed.length <= maxLength ? collapsed : `${collapsed.slice(0, maxLength - 3).trimEnd()}...`;
}
