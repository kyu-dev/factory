import type { ConfigIssue } from "../factory/parse.ts";
import type { RunEvent } from "../run/events.ts";
import type { UnreadableRun } from "../run/run-store.ts";
import type { RunListItem, RunSummary } from "../run/summary.ts";

export function renderEvent(event: RunEvent): string {
  switch (event.type) {
    case "run_started":
      return `${event.resumed ? "resuming" : "starting"} run (pid ${event.pid})`;
    case "workspace_ready": {
      const copied = event.envFiles.length === 0 ? "" : `, copied ${event.envFiles.join(", ")}`;
      const skipped =
        event.skippedEnvFiles.length === 0
          ? ""
          : `\nnot copied, not ignored in the worktree so it could be committed: ${event.skippedEnvFiles.join(", ")}`;
      return `worktree ready: ${event.path} on ${event.branch}${copied}${skipped}`;
    }
    case "setup_started":
      return `setup: ${event.commands.join(" && ")}`;
    case "setup_finished":
      return event.ok ? "setup done" : `setup failed, see ${event.log}`;
    case "step_started":
      return `[${event.execution}] ${event.stepId} (${event.kind}) started`;
    case "step_finished":
      return `[${event.stepId}] ${event.outcome}: ${event.summary}`;
    case "failure_handled":
      return event.action === "retry"
        ? `[${event.stepId}] retrying (${event.failures}/${event.max})`
        : `[${event.stepId}] sending feedback to ${event.target} (${event.failures}/${event.max})`;
    case "checkpoint":
      return event.commit === null
        ? `[${event.stepId}] nothing to commit`
        : `[${event.stepId}] committed ${event.commit.slice(0, 12)}`;
    case "run_finished":
      return event.error === null ? `run ${event.status}` : `run ${event.status}: ${event.error}`;
  }
}

export function renderRunSummary(summary: RunSummary): string {
  const rows: [string, string][] = [
    ["status", summary.pid === null ? summary.status : `${summary.status} (pid ${summary.pid})`],
    ["project", summary.project],
    ["task", firstLine(summary.task)],
  ];
  if (summary.step !== null) {
    rows.push(["step", summary.step]);
  }
  if (summary.worktree !== null) {
    rows.push(["worktree", `${summary.worktree} (${summary.branch})`]);
  }
  const lastCheckpoint = summary.checkpoints.at(-1);
  if (lastCheckpoint !== undefined) {
    rows.push(["commits", `${summary.checkpoints.length}, last ${lastCheckpoint.commit.slice(0, 12)}`]);
  }
  const failures = Object.entries(summary.failures).filter(([, count]) => count > 0);
  if (failures.length > 0) {
    rows.push(["failures", failures.map(([step, count]) => `${step}=${count}`).join(", ")]);
  }
  if (summary.error !== null) {
    rows.push(["error", summary.error.message]);
  }
  rows.push(["logs", summary.paths.run]);

  const width = Math.max(...rows.map(([label]) => label.length));
  const body = rows.map(([label, value]) => `  ${label.padEnd(width)}  ${indentContinuation(value, width + 4)}`);
  return [`run ${summary.id}`, ...body].join("\n");
}

export function renderRunList(runs: readonly RunListItem[], unreadable: readonly UnreadableRun[]): string {
  const rows = runs.map((run) => [run.id, run.project, run.status, run.step ?? "-", firstLine(run.task)]);
  const widths = [0, 1, 2, 3].map((column) => Math.max(...rows.map((row) => row[column]!.length)));
  const lines = rows.map((row) => row.map((cell, column) => (column < 4 ? cell.padEnd(widths[column]!) : cell)).join("  "));
  const problems = unreadable.map((run) => `unreadable run ${run.project}/${run.run}: ${run.message}`);
  return [...(lines.length === 0 ? ["no runs"] : lines), ...problems].join("\n");
}

export function renderIssues(label: string, issues: readonly ConfigIssue[]): string[] {
  return issues.map((issue) => {
    const location = issue.line === null ? "" : `line ${issue.line}:${issue.column} `;
    const path = issue.path === "" ? "" : `${issue.path}: `;
    return `${label} ${location}${path}${issue.message}`;
  });
}

function firstLine(text: string): string {
  const line = text.split("\n").find((candidate) => candidate.trim() !== "") ?? "";
  return line.length > 80 ? `${line.slice(0, 77)}...` : line;
}

function indentContinuation(text: string, indent: number): string {
  return text.split("\n").join(`\n${" ".repeat(indent)}`);
}
