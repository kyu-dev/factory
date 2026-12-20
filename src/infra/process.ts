import { type ChildProcess, spawn } from "node:child_process";

export interface ProcessOptions {
  cwd: string;
  input?: string | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  signal?: AbortSignal;
  onStdout?: (chunk: Buffer) => void;
  onStderr?: (chunk: Buffer) => void;
}

export interface ProcessResult {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
}

export class CommandNotFoundError extends Error {
  readonly command: string;

  constructor(command: string) {
    super(`"${command}" was not found in PATH`);
    this.name = "CommandNotFoundError";
    this.command = command;
  }
}

export function runProcess(
  command: string,
  args: readonly string[],
  options: ProcessOptions,
): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ["pipe", "pipe", "pipe"],
      detached: true,
    });
    const stop = () => killProcessGroup(child.pid);
    options.signal?.addEventListener("abort", stop, { once: true });

    child.stdout.on("data", (chunk: Buffer) => options.onStdout?.(chunk));
    child.stderr.on("data", (chunk: Buffer) => options.onStderr?.(chunk));
    child.stdin.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code !== "EPIPE") reject(error);
    });
    child.on("error", (error: NodeJS.ErrnoException) => {
      options.signal?.removeEventListener("abort", stop);
      reject(error.code === "ENOENT" ? new CommandNotFoundError(command) : error);
    });
    child.on("close", (exitCode, signal) => {
      options.signal?.removeEventListener("abort", stop);
      resolve({ exitCode, signal });
    });

    if (options.signal?.aborted) stop();
    child.stdin.end(options.input);
  });
}

function killProcessGroup(pid: number | undefined) {
  if (pid === undefined) return;
  try {
    process.kill(-pid, "SIGTERM");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
}

export function describeExit(result: ProcessResult): string {
  return result.signal === null ? `exit code ${result.exitCode}` : `signal ${result.signal}`;
}

export function spawnDetached(
  command: string,
  args: readonly string[],
  options: { cwd: string; logFd: number },
): ChildProcess {
  return spawn(command, args, {
    cwd: options.cwd,
    detached: true,
    stdio: ["ignore", options.logFd, options.logFd],
  });
}
