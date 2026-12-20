import { closeLogFile, openLogFile } from "../infra/fs.js";
import { describeExit, runProcess } from "../infra/process.js";

const FAILED_OUTPUT_TAIL_LENGTH = 16 * 1024;

export type GatesResult = { ok: true } | { ok: false; feedback: string };

interface FailedGate {
  command: string;
  exit: string;
  outputTail: string;
}

export async function runGates(
  gates: readonly string[],
  cwd: string,
  logFile: string,
  signal: AbortSignal,
): Promise<GatesResult> {
  const log = await openLogFile(logFile);
  const failures: FailedGate[] = [];
  try {
    for (const command of gates) {
      log.write(`$ ${command}\n`);
      let outputTail = "";
      const capture = (chunk: Buffer) => {
        log.write(chunk);
        outputTail = (outputTail + chunk.toString("utf8")).slice(-FAILED_OUTPUT_TAIL_LENGTH);
      };
      const result = await runProcess("/bin/sh", ["-c", command], {
        cwd,
        signal,
        onStdout: capture,
        onStderr: capture,
      });
      log.write(`\n[${describeExit(result)}]\n\n`);
      signal.throwIfAborted();
      if (result.exitCode !== 0) {
        failures.push({ command, exit: describeExit(result), outputTail });
      }
    }
  } finally {
    await closeLogFile(log);
  }
  if (failures.length === 0) return { ok: true };
  return { ok: false, feedback: gatesFeedback(failures, gates.length, logFile) };
}

export function gatesFeedback(
  failures: readonly FailedGate[],
  total: number,
  logFile: string,
): string {
  const sections = failures.map(({ command, exit, outputTail }) => {
    const output = outputTail.trim() === "" ? "(no output)" : outputTail.trimEnd();
    return `### \`${command}\` failed (${exit})\n\`\`\`\n${output}\n\`\`\``;
  });
  return [
    `${failures.length} of ${total} gate(s) failed.`,
    ...sections,
    `Full log: ${logFile}`,
  ].join("\n\n");
}
