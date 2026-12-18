import { StringDecoder } from "node:string_decoder";
import { FactoryError, isNodeError } from "../errors.ts";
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

export async function runJsonStreamingHarness(input: {
  binary: string;
  args: readonly string[];
  invocation: HarnessInvocation;
  env: NodeJS.ProcessEnv;
  onEvent: (event: unknown) => void;
}): Promise<StreamingProcessResult> {
  const { invocation } = input;
  const eventsLog = await LogFile.open(invocation.logs.events);
  const stderrLog = await LogFile.open(invocation.logs.stderr);
  const stderr = new TailBuffer(STDERR_TAIL_BYTES);
  const splitter = new JsonLineSplitter();
  const dispatch = (lines: string[]) => {
    for (const line of lines) {
      const event = parseJson(line);
      if (event !== undefined) {
        input.onEvent(event);
      }
    }
  };

  try {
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
        dispatch(splitter.push(chunk));
      },
      onStderr: (chunk) => {
        stderrLog.write(chunk);
        stderr.push(chunk);
      },
    });
    dispatch(splitter.end());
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

function parseJson(line: string): unknown {
  try {
    return JSON.parse(line) as unknown;
  } catch {
    return undefined;
  }
}
