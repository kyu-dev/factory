import { execFile, spawn, type ChildProcess } from "node:child_process";
import { createWriteStream, type WriteStream } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { promisify } from "node:util";
import { AbortedError, isNodeError } from "../errors.ts";
import { formatDuration } from "./duration.ts";

const execFileAsync = promisify(execFile);

const KILL_GRACE_PERIOD_MS = 5_000;


export interface ProcessSpec {
  command: string;
  args: readonly string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  signal: AbortSignal;
  timeoutMs: number;
  input?: string;
  onStdout?: (chunk: Buffer) => void;
  onStderr?: (chunk: Buffer) => void;
}

export interface ProcessResult {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  timedOutAfterMs: number | null;
}

interface ProcessStop {
  hasTimedOut: () => boolean;
  cleanup: () => void;
}

export function runProcess(spec: ProcessSpec): Promise<ProcessResult> {
  if (spec.signal.aborted) {
    return Promise.reject(new AbortedError());
  }
  return new Promise((resolve, reject) => {
    const child = spawn(spec.command, spec.args, {
      cwd: spec.cwd,
      env: spec.env,
      stdio: ["pipe", "pipe", "pipe"],
      detached: true,
    });
    child.stdin.on("error", (error) => {
      if (!isNodeError(error, "EPIPE")) {
        child.emit("error", error);
      }
    });
    child.stdin.end(spec.input);
    const stop = attachStopHandling(child, spec);
    child.stdout.on("data", (chunk: Buffer) => spec.onStdout?.(chunk));
    child.stderr.on("data", (chunk: Buffer) => spec.onStderr?.(chunk));
    child.once("error", (error) => {
      stop.cleanup();
      reject(error);
    });
    child.once("close", (exitCode, signal) => {
      stop.cleanup();
      if (spec.signal.aborted) {
        reject(new AbortedError());
        return;
      }
      resolve({ exitCode, signal, timedOutAfterMs: stop.hasTimedOut() ? spec.timeoutMs : null });
    });
  });
}

function attachStopHandling(child: ChildProcess, spec: ProcessSpec): ProcessStop {
  let killTimer: NodeJS.Timeout | undefined;
  let timedOut = false;
  const stop = (): void => {
    if (killTimer !== undefined) {
      return;
    }
    signalProcessGroup(child.pid, "SIGTERM");
    killTimer = setTimeout(() => signalProcessGroup(child.pid, "SIGKILL"), KILL_GRACE_PERIOD_MS);
  };
  const timeoutTimer = setTimeout(() => {
    timedOut = true;
    stop();
  }, spec.timeoutMs);
  spec.signal.addEventListener("abort", stop, { once: true });
  return {
    hasTimedOut: () => timedOut,
    cleanup: () => {
      spec.signal.removeEventListener("abort", stop);
      clearTimeout(timeoutTimer);
      if (killTimer !== undefined) {
        clearTimeout(killTimer);
      }
    },
  };
}

function signalProcessGroup(pid: number | undefined, signal: NodeJS.Signals): void {
  if (pid !== undefined) {
    signalProcess(-pid, signal);
  }
}

export function signalProcess(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(pid, signal);
  } catch (error) {
    if (!isNodeError(error, "ESRCH")) {
      throw error;
    }
  }
}

export function describeExit(result: ProcessResult): string {
  if (result.timedOutAfterMs !== null) {
    return `timed out after ${formatDuration(result.timedOutAfterMs)}`;
  }
  return result.signal === null ? `exit code ${result.exitCode}` : `killed by ${result.signal}`;
}

export function succeeded(result: ProcessResult): boolean {
  return result.exitCode === 0 && result.timedOutAfterMs === null;
}

export function spawnDetached(
  command: string,
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  logFd: number,
): ChildProcess {
  return spawn(command, args, {
    cwd,
    env,
    detached: true,
    stdio: ["ignore", logFd, logFd],
  });
}

export async function processStartTime(pid: number): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync("ps", ["-o", "lstart=", "-p", String(pid)], {
      env: { ...process.env, LC_ALL: "C" },
    });
    const startedAt = stdout.trim();
    return startedAt === "" ? null : startedAt;
  } catch {
    return null;
  }
}

export class TailBuffer {
  private readonly maxBytes: number;
  private chunks: Buffer[] = [];
  private size = 0;
  private truncated = false;

  constructor(maxBytes: number) {
    this.maxBytes = maxBytes;
  }

  push(chunk: Buffer): void {
    this.chunks.push(chunk);
    this.size += chunk.length;
    while (this.chunks.length > 1 && this.size - this.chunks[0]!.length >= this.maxBytes) {
      this.size -= this.chunks.shift()!.length;
      this.truncated = true;
    }
  }

  get isTruncated(): boolean {
    return this.truncated || this.size > this.maxBytes;
  }

  toString(): string {
    const buffer = Buffer.concat(this.chunks);
    const tail = buffer.length > this.maxBytes ? buffer.subarray(buffer.length - this.maxBytes) : buffer;
    return tail.toString("utf8").replace(/^�+/, "");
  }
}

export class LogFile {
  private readonly stream: WriteStream;

  private constructor(stream: WriteStream) {
    this.stream = stream;
  }

  static async open(path: string): Promise<LogFile> {
    await mkdir(dirname(path), { recursive: true });
    return new LogFile(createWriteStream(path, { flags: "a" }));
  }

  write(data: string | Buffer): void {
    this.stream.write(data);
  }

  close(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.stream.once("error", reject);
      this.stream.end(() => resolve());
    });
  }
}
