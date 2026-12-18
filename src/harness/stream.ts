import { StringDecoder } from "node:string_decoder";
import { FactoryError, isNodeError } from "../errors.ts";
import { parseJsonOrUndefined } from "../infra/fs.ts";
import { LogFile, runProcess, TailBuffer, type ProcessResult } from "../infra/process.ts";
import type { HarnessInvocation } from "./harness.ts";

const STDERR_TAIL_BYTES = 8 * 1024;


export class JsonLineSplitter {
  private readonly decoder = new StringDecoder("utf8");
  private buffer = "";

  push(chunk: Buffer): string[] {
    this.buffer += this.decoder.write(chunk);
    return this.drain(false);
  }

  end(): string[] {
    this.buffer += this.decoder.end();
    return this.drain(true);
  }

  private drain(final: boolean): string[] {
    const lines = this.buffer.split("\n");
    this.buffer = final ? "" : (lines.pop() ?? "");
    return lines.map((line) => line.replace(/\r$/, "")).filter((line) => line.trim() !== "");
  }
}

export interface StreamingProcessResult {
  process: ProcessResult;
  stderr: string;
}

interface StreamingHarnessInput {
  binary: string;
  args: readonly string[];
  invocation: HarnessInvocation;
  env: NodeJS.ProcessEnv;
  onEvent: (event: unknown) => void;
}

export async function runJsonStreamingHarness(input: StreamingHarnessInput): Promise<StreamingProcessResult> {
  const eventsLog = await LogFile.open(input.invocation.logs.events);
  const stderrLog = await LogFile.open(input.invocation.logs.stderr);
  const stderr = new TailBuffer(STDERR_TAIL_BYTES);
  const splitter = new JsonLineSplitter();
  try {
    const result = await runStreamingProcess(input, eventsLog, stderrLog, stderr, splitter);
    return { process: result, stderr: stderr.toString().trim() };
  } catch (error) {
    if (isNodeError(error, "ENOENT")) {
      throw new FactoryError("HARNESS_UNAVAILABLE", `"${input.binary}" was not found in PATH`);
    }
    throw error;
  } finally {
    await Promise.all([eventsLog.close(), stderrLog.close()]);
  }
}

async function runStreamingProcess(
  input: StreamingHarnessInput,
  eventsLog: LogFile,
  stderrLog: LogFile,
  stderr: TailBuffer,
  splitter: JsonLineSplitter,
): Promise<ProcessResult> {
  const { invocation } = input;
  const result = await runProcess({
    command: input.binary,
    args: input.args,
    cwd: invocation.cwd,
    env: input.env,
    signal: invocation.signal,
    timeoutMs: invocation.timeoutMs,
    input: invocation.prompt,
    onStdout: (chunk) => {
      eventsLog.write(chunk);
      dispatchJsonLines(splitter.push(chunk), input.onEvent);
    },
    onStderr: (chunk) => {
      stderrLog.write(chunk);
      stderr.push(chunk);
    },
  });
  dispatchJsonLines(splitter.end(), input.onEvent);
  return result;
}

function dispatchJsonLines(lines: string[], onEvent: (event: unknown) => void): void {
  for (const line of lines) {
    const event = parseJsonOrUndefined(line);
    if (event !== undefined) {
      onEvent(event);
    }
  }
}
