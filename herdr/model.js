/**
 * @typedef {"queued" | "running" | "succeeded" | "failed" | "interrupted" | "abandoned"} RunStatus
 * @typedef {"working" | "blocked" | "done" | "idle"} StatusColor
 * @typedef {"pending" | "running" | "passed" | "rejected" | "errored"} NodeState
 * @typedef {"resume" | "stop" | "abandon"} RunAction
 *
 * @typedef {object} Run
 * @property {string} id
 * @property {string} project
 * @property {string} task
 * @property {RunStatus} status
 * @property {string | null} step
 * @property {string} createdAt
 * @property {string} updatedAt
 * @property {string | null} finishedAt
 * @property {Record<string, number>} failures
 * @property {{ message: string } | null} error
 * @property {string | null} branch
 * @property {{ commit: string }[]} checkpoints
 * @property {{ run: string }} paths
 *
 * @typedef {object} FlowStep
 * @property {string} id
 * @property {"agent" | "gate"} kind
 * @property {string | null} agent
 * @property {readonly string[] | null} commands
 * @property {{ action: "retry" | "goto", target: string, max: number } | null} onFail
 *
 * @typedef {object} Execution
 * @property {string} stepId
 * @property {string} startedAt
 * @property {string | null} finishedAt
 * @property {"passed" | "rejected" | "errored" | null} outcome
 * @property {string} directory
 *
 * @typedef {object} RunDetailsFields
 * @property {FlowStep[] | null} flow
 * @property {{ startedAt: string, finishedAt: string | null, ok: boolean | null } | null} setup
 * @property {Execution[]} executions
 *
 * @typedef {Run & RunDetailsFields} RunDetails
 *
 * @typedef {object} FlowNode
 * @property {string} id
 * @property {"setup" | "agent" | "gate"} kind
 * @property {string} title
 * @property {readonly string[]} commands
 * @property {NodeState} state
 * @property {number} executions
 * @property {number | null} duration
 * @property {{ target: string, retry: boolean, failures: number, max: number } | null} loop
 * @property {string | null} directory
 *
 * @typedef {{ file: string | null, line: number | null, issue: string }} Finding
 */

export const MAX_RUNS = 20;

/** @type {Record<RunStatus, StatusColor>} */
const STATUS_COLORS = {
  running: "working",
  failed: "blocked",
  interrupted: "blocked",
  succeeded: "done",
  queued: "idle",
  abandoned: "idle",
};

const RESUMABLE = ["queued", "interrupted", "failed"];
const FINAL = ["succeeded", "abandoned"];
const RUN_FILES = ["state.json", "events.jsonl", "lock"];

/**
 * @param {{ code: number, stdout: string, stderr: string }} result
 * @returns {{ value: any } | { error: string }}
 */
export function readCliResult(result) {
  let value;
  try {
    value = JSON.parse(result.stdout);
  } catch {
    value = undefined;
  }
  if (result.code !== 0) {
    if (typeof value?.error?.message === "string") return { error: value.error.message };
    return { error: result.stderr.trim().split("\n")[0] || `factory exited with code ${result.code}` };
  }
  return value === undefined ? { error: "factory returned invalid JSON" } : { value };
}

/**
 * @param {readonly Run[]} runs
 * @returns {Run[]}
 */
export function orderRuns(runs) {
  return [...runs]
    .sort((left, right) => running(right) - running(left) || right.createdAt.localeCompare(left.createdAt))
    .slice(0, MAX_RUNS);
}

/** @param {Run} run */
function running(run) {
  return run.status === "running" ? 1 : 0;
}

/**
 * @param {RunStatus} status
 * @returns {StatusColor}
 */
export function statusColor(status) {
  return STATUS_COLORS[status] ?? "idle";
}

/**
 * @param {RunStatus} status
 * @returns {RunAction[]}
 */
export function runActions(status) {
  /** @type {RunAction[]} */
  const actions = [];
  if (RESUMABLE.includes(status)) actions.push("resume");
  if (status === "running") actions.push("stop");
  if (!FINAL.includes(status)) actions.push("abandon");
  return actions;
}

/**
 * @param {RunAction} action
 * @param {string} runId
 * @returns {string[]}
 */
export function actionArgs(action, runId) {
  return action === "resume" ? ["resume", runId, "--detach", "--json"] : [action, runId, "--json"];
}

/**
 * @param {ReadonlySet<string>} seenRunning
 * @param {readonly Run[]} runs
 * @returns {Run[]}
 */
export function endedRuns(seenRunning, runs) {
  return runs.filter((run) => seenRunning.has(run.id) && run.status !== "running");
}

/**
 * @param {readonly Run[]} runs
 * @returns {string[]}
 */
export function runsFolders(runs) {
  return [...new Set(runs.map((run) => parent(run.paths.run)))];
}

/**
 * @param {readonly string[]} paths
 * @param {string} folder
 */
export function touchesRuns(paths, folder) {
  return paths.some((path) => {
    if (path === folder) return true;
    if (!path.startsWith(`${folder}/`)) return false;
    const parts = path.slice(folder.length + 1).split("/");
    return parts.length === 1 || (parts.length === 2 && RUN_FILES.includes(parts[1] ?? ""));
  });
}

/** @param {string} path */
function parent(path) {
  return path.slice(0, path.lastIndexOf("/"));
}

/**
 * @param {Run} run
 * @param {number} now
 */
export function runDuration(run, now) {
  return span(run.createdAt, run.finishedAt, run, now);
}

/**
 * @param {string} start
 * @param {string | null} end
 * @param {Run} run
 * @param {number} now
 */
function span(start, end, run, now) {
  const until = end !== null ? Date.parse(end) : run.status === "running" ? now : Date.parse(run.updatedAt);
  return Math.max(0, until - Date.parse(start));
}

/** @param {number} ms */
export function formatDuration(ms) {
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

/**
 * @param {RunDetails} details
 * @param {number} now
 * @returns {FlowNode[]}
 */
export function flowNodes(details, now) {
  const setup = setupNode(details, now);
  const steps = (details.flow ?? []).map((step) => stepNode(step, details, now));
  return setup === null ? steps : [setup, ...steps];
}

/**
 * @param {RunDetails} details
 * @param {number} now
 * @returns {FlowNode | null}
 */
function setupNode(details, now) {
  const { setup } = details;
  if (setup === null) return null;
  const failed = setup.ok === false;
  if (!failed && !(setup.finishedAt === null && details.status === "running")) return null;
  return {
    id: "setup",
    kind: "setup",
    title: "setup",
    commands: [],
    state: failed ? "errored" : "running",
    executions: 1,
    duration: span(setup.startedAt, setup.finishedAt, details, now),
    loop: null,
    directory: null,
  };
}

/**
 * @param {FlowStep} step
 * @param {RunDetails} details
 * @param {number} now
 * @returns {FlowNode}
 */
function stepNode(step, details, now) {
  const executions = details.executions.filter((execution) => execution.stepId === step.id);
  const latest = executions.at(-1) ?? null;
  const { onFail } = step;
  return {
    id: step.id,
    kind: step.kind,
    title: step.agent ?? step.id,
    commands: step.commands ?? [],
    state: executionState(latest, details.status),
    executions: executions.length,
    duration: latest === null ? null : span(latest.startedAt, latest.finishedAt, details, now),
    loop:
      onFail === null
        ? null
        : { target: onFail.target, retry: onFail.action === "retry", failures: details.failures[step.id] ?? 0, max: onFail.max },
    directory: latest?.directory ?? null,
  };
}

/**
 * @param {Execution | null} latest
 * @param {RunStatus} status
 * @returns {NodeState}
 */
function executionState(latest, status) {
  if (latest === null) return "pending";
  if (latest.outcome !== null) return latest.outcome;
  if (status === "running") return "running";
  return status === "failed" ? "errored" : "pending";
}

/**
 * @param {string} text
 * @returns {{ pass: boolean, findings: Finding[] } | null}
 */
export function parseVerdict(text) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value?.pass !== "boolean") return null;
  const findings = Array.isArray(value.findings) ? value.findings : [];
  return {
    pass: value.pass,
    findings: findings
      .filter((/** @type {any} */ finding) => typeof finding?.issue === "string")
      .map((/** @type {any} */ finding) => ({
        file: typeof finding.file === "string" ? finding.file : null,
        line: typeof finding.line === "number" ? finding.line : null,
        issue: finding.issue,
      })),
  };
}
