import { exec } from "herdr";

/** @typedef {import("../dist/cli/run-view.js").RunView} RunView */
/** @typedef {import("../dist/cli/project-view.js").ProjectView} ProjectView */
/** @typedef {RunView["history"][number]} StepRecord */
/** @typedef {RunView["step"]} Step */
/** @typedef {"done" | "active" | "failed" | "stopped" | "pending"} NodeState */

export const STEPS = /** @type {const} */ (["setup", "coder", "gates", "commit", "reviewer"]);

export const STEP_LABELS = {
  setup: "Setup",
  coder: "Coder",
  gates: "Gates",
  commit: "Commit",
  reviewer: "Reviewer",
};

const GOOD_OUTCOMES = ["setupDone", "coded", "gatesPassed", "committed", "accepted"];
const BAD_OUTCOMES = ["gatesFailed", "rejected", "failed"];

/** @type {Record<string, string>} */
const SENT_BACK_BY = { gatesFailed: "the gates", rejected: "the reviewer" };

/**
 * @param {string[]} args
 * @param {number} [timeout]
 * @returns {Promise<{ value: any } | { error: string }>}
 */
export async function factory(args, timeout) {
  let result;
  try {
    result = await exec("factory", [...args, "--json"], timeout === undefined ? {} : { timeout });
  } catch (error) {
    return { error: `factory cannot be run: ${error instanceof Error ? error.message : error}` };
  }
  let value;
  try {
    value = JSON.parse(result.stdout);
  } catch {
    value = undefined;
  }
  if (result.code !== 0) {
    const message = value?.error?.message ?? result.stderr.trim();
    return { error: message || `factory exited with ${result.code}` };
  }
  return value === undefined ? { error: "factory printed invalid JSON" } : { value };
}

/** @param {RunView} run */
export function isAlive(run) {
  return run.status === "running" && run.pid !== null;
}

/** @param {RunView} run */
export function isStalled(run) {
  return run.status === "running" && run.pid === null;
}

/**
 * @param {RunView} run
 * @param {Step} step
 * @returns {NodeState}
 */
export function nodeState(run, step) {
  const record = lastRecord(run, step);
  if (record === undefined) return run.status === "succeeded" ? "done" : "pending";
  if (record.finishedAt === null) return isAlive(run) ? "active" : "stopped";
  if (GOOD_OUTCOMES.includes(record.outcome)) return "done";
  if (BAD_OUTCOMES.includes(record.outcome)) return "failed";
  return "stopped";
}

/**
 * @param {RunView} run
 * @param {Step} step
 * @returns {StepRecord | undefined}
 */
export function lastRecord(run, step) {
  const iteration = step === "setup" ? 1 : run.iteration;
  return [...run.history]
    .reverse()
    .find((record) => record.step === step && record.iteration === iteration);
}

/**
 * @param {RunView} run
 * @param {"coder" | "reviewer"} agent
 * @returns {{ harness: string, model: string | null }}
 */
export function agentOf(run, agent) {
  const record = lastRecord(run, agent);
  if (record?.harness) return { harness: record.harness, model: record.model };
  const configured = run.settings?.[agent];
  return { harness: configured?.harness ?? "unknown", model: configured?.model ?? null };
}

/** @param {RunView} run */
export function sentBackBy(run) {
  const previous = run.history.filter((record) => record.iteration === run.iteration - 1);
  const last = previous.at(-1);
  return last ? (SENT_BACK_BY[last.outcome] ?? null) : null;
}

/** @param {RunView} run */
export function iterations(run) {
  return [...new Set(run.history.map((record) => record.iteration))].map((iteration) => ({
    iteration,
    records: run.history.filter((record) => record.iteration === iteration),
  }));
}

/** @param {StepRecord} record */
export function recordTone(record) {
  if (record.finishedAt === null) return "active";
  if (GOOD_OUTCOMES.includes(record.outcome)) return "done";
  if (BAD_OUTCOMES.includes(record.outcome)) return "failed";
  return "stopped";
}

/** @param {string | null} text */
export function firstLine(text) {
  return (text ?? "").split("\n").find((line) => line.trim() !== "") ?? "";
}

/**
 * @param {string} from
 * @param {string | null} to
 */
export function duration(from, to) {
  const ms = (to === null ? Date.now() : Date.parse(to)) - Date.parse(from);
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** @param {RunView} run */
export function conclusion(run) {
  if (run.status === "succeeded") {
    const review = lastRecord(run, "reviewer");
    const commit = run.lastCommit
      ? `\n\nLast commit \`${run.lastCommit.slice(0, 7)}\` on \`${run.branch}\`.`
      : "";
    return `**Accepted by the reviewer.**${commit}${review?.summary ? `\n\n${review.summary}` : ""}`;
  }
  if (run.status === "failed") {
    return `**Failed:** ${run.error ?? "unknown error"}${run.feedback ? `\n\n${run.feedback}` : ""}`;
  }
  if (run.status === "interrupted") {
    return `**Stopped** during ${STEP_LABELS[run.step].toLowerCase()}. Resume to continue from there.`;
  }
  if (isStalled(run)) return "**Stalled:** no process runs it anymore. Resume it.";
  if (run.feedback) return `**Working on feedback:**\n\n${run.feedback}`;
  return null;
}
