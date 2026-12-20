import { StringDecoder } from "node:string_decoder";
import { closeLogFile, openLogFile } from "../infra/fs.js";
import { type ProcessResult, runProcess } from "../infra/process.js";
import type { HarnessInvocation } from "./harness.js";

const STDERR_TAIL_LENGTH = 8 * 1024;

export interface JsonLinesCommand {
  command: string;
  args: readonly string[];
  invocation: HarnessInvocation;
  env?: NodeJS.ProcessEnv | undefined;
  onEvent: (event: unknown) => void;
}

export interface JsonLinesResult {
  process: ProcessResult;
  stderrTail: string;
}

export async function runJsonLinesCommand(command: JsonLinesCommand): Promise<JsonLinesResult> {
  const { invocation, onEvent } = command;
  const eventsLog = await openLogFile(invocation.logs.events);
  const stderrLog = await openLogFile(invocation.logs.stderr);
  const decoder = new StringDecoder("utf8");
  let pendingLine = "";
  let stderrTail = "";

  const dispatch = (lines: string[]) => {
    for (const line of lines) {
      const event = parseJsonLine(line);
      if (event !== undefined) onEvent(event);
    }
  };

  try {
    const result = await runProcess(command.command, command.args, {
      cwd: invocation.cwd,
      input: invocation.prompt,
      signal: invocation.signal,
      env: command.env,
      onStdout: (chunk) => {
        eventsLog.write(chunk);
        const lines = (pendingLine + decoder.write(chunk)).split("\n");
        pendingLine = lines.pop() ?? "";
        dispatch(lines);
      },
      onStderr: (chunk) => {
        stderrLog.write(chunk);
        stderrTail = (stderrTail + chunk.toString("utf8")).slice(-STDERR_TAIL_LENGTH);
      },
    });
    dispatch([pendingLine + decoder.end()]);
    return { process: result, stderrTail: stderrTail.trim() };
  } finally {
    await Promise.all([closeLogFile(eventsLog), closeLogFile(stderrLog)]);
  }
}

function parseJsonLine(line: string): unknown {
  if (line.trim() === "") return undefined;
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}
