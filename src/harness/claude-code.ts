import { z } from "zod";
import { describeExit, type ProcessResult } from "../infra/process.js";
import { Harness, type HarnessInvocation, type HarnessResult } from "./harness.js";
import { runJsonLinesCommand } from "./stream.js";

const PARENT_CLAUDE_SESSION_VARIABLES = [
  "CLAUDECODE",
  "CLAUDE_PID",
  "CLAUDE_EFFORT",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_CODE_EXECPATH",
  "CLAUDE_CODE_SESSION_ID",
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_CHILD_NOTES_DIR",
  "CLAUDE_CODE_BRIDGE_SESSION_ID",
  "CLAUDE_CODE_MESSAGING_SOCKET",
  "CLAUDE_CODE_MESSAGING_TOKEN",
  "CLAUDE_CODE_SESSION_ATTENDED",
  "CLAUDE_CODE_STARTER_READS_FOLDER_SETTINGS",
];

const initEventSchema = z.object({
  type: z.literal("system"),
  subtype: z.literal("init"),
});

const resultEventSchema = z.object({
  type: z.literal("result"),
  subtype: z.string(),
  is_error: z.boolean(),
  result: z.string().optional(),
  errors: z.array(z.string()).optional(),
});

type ResultEvent = z.output<typeof resultEventSchema>;

export class ClaudeCodeHarness extends Harness {
  private readonly binary: string;

  constructor(binary = "claude") {
    super();
    this.binary = binary;
  }

  async invoke(invocation: HarnessInvocation): Promise<HarnessResult> {
    let resultEvent: ResultEvent | null = null;
    const { process: processResult, stderrTail } = await runJsonLinesCommand({
      command: this.binary,
      args: this.buildArguments(invocation),
      invocation,
      env: withoutParentClaudeSession(process.env),
      onEvent: (event) => {
        if (initEventSchema.safeParse(event).success) {
          invocation.onSessionStarted();
          return;
        }
        const parsed = resultEventSchema.safeParse(event);
        if (parsed.success) resultEvent = parsed.data;
      },
    });
    return interpret(resultEvent, processResult, stderrTail);
  }

  private buildArguments(invocation: HarnessInvocation): string[] {
    const { session, model, additionalDirectories } = invocation;
    return [
      "--print",
      "--output-format",
      "stream-json",
      "--verbose",
      "--permission-mode",
      "bypassPermissions",
      ...(session.resume ? ["--resume", session.id] : ["--session-id", session.id]),
      ...(model === undefined ? [] : ["--model", model]),
      ...additionalDirectories.flatMap((directory) => ["--add-dir", directory]),
    ];
  }
}

function interpret(
  resultEvent: ResultEvent | null,
  processResult: ProcessResult,
  stderrTail: string,
): HarnessResult {
  const exit = describeExit(processResult);
  const stderr = stderrTail === "" ? "" : `\n${stderrTail}`;
  if (processResult.signal !== null) {
    return { ok: false, error: `claude was stopped by ${exit}${stderr}` };
  }
  if (resultEvent === null) {
    return { ok: false, error: `claude ended with ${exit} without a result${stderr}` };
  }
  if (resultEvent.is_error || resultEvent.subtype !== "success") {
    const details = [resultEvent.result, ...(resultEvent.errors ?? [])].filter(Boolean);
    const suffix = details.length > 0 ? `: ${details.join("\n")}` : "";
    return { ok: false, error: `claude failed with ${resultEvent.subtype}${suffix}` };
  }
  if (processResult.exitCode !== 0) {
    return { ok: false, error: `claude reported success but ended with ${exit}${stderr}` };
  }
  return { ok: true, output: resultEvent.result ?? "" };
}

function withoutParentClaudeSession(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const cleaned = { ...env };
  for (const name of PARENT_CLAUDE_SESSION_VARIABLES) delete cleaned[name];
  return cleaned;
}
