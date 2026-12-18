import { describeExit, runProcess, TailBuffer, type LogFile, type ProcessResult } from "../infra/process.ts";

export const SHELL = "/bin/sh";

export interface ShellCommandInput {
  command: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  signal: AbortSignal;
  timeoutMs: number;
  log: LogFile;
  tailBytes: number;
}

export interface ShellCommandResult {
  process: ProcessResult;
  output: string;
  truncated: boolean;
}

export async function runLoggedShellCommand(input: ShellCommandInput): Promise<ShellCommandResult> {
  input.log.write(`$ ${input.command}\n`);
  const tail = new TailBuffer(input.tailBytes);
  const capture = (chunk: Buffer) => {
    input.log.write(chunk);
    tail.push(chunk);
  };
  const result = await runProcess({
    command: SHELL,
    args: ["-c", input.command],
    cwd: input.cwd,
    env: input.env,
    signal: input.signal,
    timeoutMs: input.timeoutMs,
    onStdout: capture,
    onStderr: capture,
  });
  input.log.write(`\n[${describeExit(result)}]\n\n`);
  return { process: result, output: tail.toString(), truncated: tail.isTruncated };
}
