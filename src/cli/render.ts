import type { RunState } from "../run/state.js";
import type { RunView } from "./run-view.js";

export function print<T>(json: boolean, data: T, render: (data: T) => string) {
  const text = json ? JSON.stringify(data, null, 2) : render(data);
  process.stdout.write(`${text}\n`);
}

export function renderRun(run: RunView): string {
  const lines = [
    `${run.id}  ${run.status}  (project ${run.project})`,
    `task:      ${run.task}`,
    `progress:  iteration ${run.iteration} · step ${run.step}`,
    `branch:    ${run.branch}`,
    `worktree:  ${run.worktree}`,
    `logs:      ${run.directory}`,
  ];
  if (run.pid !== null) lines.push(`process:   ${run.pid}`);
  if (run.lastCommit !== null) lines.push(`commit:    ${run.lastCommit}`);
  if (run.error !== null) lines.push(`error:     ${run.error}`);
  if (run.feedback !== null) lines.push("feedback:", indent(run.feedback));
  return lines.join("\n");
}

export function renderRunList(runs: readonly RunView[]): string {
  if (runs.length === 0) return "No runs yet.";
  return runs
    .map((run) =>
      [
        run.id,
        run.project,
        run.status.padEnd(11),
        `#${run.iteration}`,
        run.step.padEnd(8),
        run.task,
      ].join("  "),
    )
    .join("\n");
}

export function renderProgress(state: RunState): string {
  const time = new Date().toISOString().slice(11, 19);
  const where = state.status === "running" ? ` iteration ${state.iteration} · ${state.step}` : "";
  return `[${time}] ${state.id} ${state.status}${where}`;
}

function indent(text: string): string {
  return text
    .split("\n")
    .map((line) => `  ${line}`)
    .join("\n");
}
