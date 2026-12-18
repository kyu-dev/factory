import type { Feedback } from "./state.ts";
import type { Finding } from "./verdict.ts";

export interface FailedCommand {
  command: string;
  exit: string;
  output: string;
  truncated: boolean;
}

export function gateFeedback(stepId: string, failed: readonly FailedCommand[], total: number, logPath: string): Feedback {
  const sections = failed.map((failure) => {
    const notice = failure.truncated ? "(output truncated, last part shown)\n" : "";
    const output = failure.output.trim() === "" ? "(no output)" : failure.output.trimEnd();
    return `### \`${failure.command}\` failed (${failure.exit})\n${notice}\`\`\`\n${output}\n\`\`\``;
  });
  const body = [
    `Gate "${stepId}" failed: ${failed.length} of ${total} command(s) did not pass.`,
    ...sections,
    `Full log: ${logPath}`,
  ].join("\n\n");
  return { source: stepId, kind: "gate", body };
}

export function verdictFeedback(stepId: string, agent: string, findings: readonly Finding[]): Feedback {
  const lines = findings.map((finding) => {
    const location = finding.line === undefined ? finding.file : `${finding.file}:${finding.line}`;
    return `- ${location}: ${finding.issue}`;
  });
  const body = [`Agent "${agent}" (step "${stepId}") rejected the work:`, ...lines].join("\n");
  return { source: stepId, kind: "verdict", body };
}

export function withPendingFeedback(pending: Feedback | null, next: Feedback): Feedback {
  return pending === null ? next : { ...pending, body: `${pending.body.trimEnd()}\n\n${next.body}` };
}

export function errorFeedback(stepId: string, message: string): Feedback {
  return { source: stepId, kind: "error", body: `Step "${stepId}" ended with an error:\n${message}` };
}
