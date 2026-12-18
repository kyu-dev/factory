import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { GateStep } from "../../factory/factory.ts";
import { describeExit, LogFile, succeeded } from "../../infra/process.ts";
import { gateFeedback, type FailedCommand } from "../feedback.ts";
import { runLoggedShellCommand } from "../shell.ts";
import { passed, rejected, type StepOutcome } from "./outcome.ts";

const GATE_TAIL_BYTES = 16 * 1024;

export interface GateStepInput {
  step: GateStep;
  cwd: string;
  directory: string;
  env: NodeJS.ProcessEnv;
  signal: AbortSignal;
}

export async function executeGateStep(input: GateStepInput): Promise<StepOutcome> {
  await mkdir(input.directory, { recursive: true });
  const logPath = join(input.directory, "gate.log");
  const log = await LogFile.open(logPath);
  const failed: FailedCommand[] = [];
  try {
    for (const command of input.step.commands) {
      const result = await runLoggedShellCommand({
        command,
        cwd: input.cwd,
        env: input.env,
        signal: input.signal,
        timeoutMs: input.step.timeoutMs,
        log,
        tailBytes: GATE_TAIL_BYTES,
      });
      if (!succeeded(result.process)) {
        failed.push({ command, exit: describeExit(result.process), output: result.output, truncated: result.truncated });
      }
    }
  } finally {
    await log.close();
  }

  const total = input.step.commands.length;
  if (failed.length === 0) {
    return passed(`${total} command(s) passed`);
  }
  const failedCommands = failed.map((failure) => `\`${failure.command}\``).join(", ");
  return rejected(`${failed.length} of ${total} command(s) failed: ${failedCommands}`, gateFeedback(input.step.id, failed, total, logPath));
}
