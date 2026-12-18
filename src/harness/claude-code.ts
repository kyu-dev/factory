import { z } from "zod";
import { describeExit, succeeded, type ProcessResult } from "../infra/process.ts";
import type { Harness, HarnessInvocation, HarnessResult } from "./harness.ts";
import { runJsonStreamingHarness } from "./stream.ts";

const ORCHESTRATOR_SESSION_VARIABLES = [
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
  session_id: z.string(),
});

const resultEventSchema = z.object({
  type: z.literal("result"),
  subtype: z.string(),
  is_error: z.boolean(),
  result: z.string().optional(),
  errors: z.array(z.string()).optional(),
});

type ResultEvent = z.output<typeof resultEventSchema>;

export class ClaudeCodeHarness implements Harness {
  readonly name = "claude-code";
  readonly binary: string;

  constructor(binary = "claude") {
    this.binary = binary;
  }

  async invoke(invocation: HarnessInvocation): Promise<HarnessResult> {
    let result: ResultEvent | null = null;
    const { process: processResult, stderr } = await runJsonStreamingHarness({
      binary: this.binary,
      args: this.buildArguments(invocation),
      invocation,
      env: withoutOrchestratorSession(invocation.env),
      onEvent: (event) => {
        if (initEventSchema.safeParse(event).success) {
          invocation.onSessionStarted();
          return;
        }
        const parsed = resultEventSchema.safeParse(event);
        if (parsed.success) {
          result = parsed.data;
        }
      },
    });
    return interpret(result, processResult, stderr);
  }

  buildArguments(invocation: HarnessInvocation): string[] {
    const args = ["--print", "--output-format", "stream-json", "--verbose", "--permission-mode", "bypassPermissions"];
    args.push(...(invocation.session.resume ? ["--resume", invocation.session.id] : ["--session-id", invocation.session.id]));
    if (invocation.model !== null) {
      args.push("--model", invocation.model);
    }
    for (const directory of invocation.additionalDirectories) {
      args.push("--add-dir", directory);
    }
    args.push(...invocation.extraArgs);
    return args;
  }
}

function interpret(result: ResultEvent | null, processResult: ProcessResult, stderr: string): HarnessResult {
  const exit = describeExit(processResult);
  if (processResult.timedOutAfterMs !== null) {
    return { ok: false, error: `claude ${exit}${formatStderr(stderr)}` };
  }
  if (processResult.signal !== null) {
    return { ok: false, error: `claude was ${exit}${formatStderr(stderr)}` };
  }
  if (result === null) {
    return { ok: false, error: `claude ended (${exit}) without a result${formatStderr(stderr)}` };
  }
  if (result.is_error || result.subtype !== "success") {
    const details = [result.result, ...(result.errors ?? [])].filter((part) => part !== undefined && part !== "");
    return { ok: false, error: `${result.subtype}${details.length > 0 ? `: ${details.join("\n")}` : ""}` };
  }
  if (!succeeded(processResult)) {
    return { ok: false, error: `claude reported success but ended with ${exit}${formatStderr(stderr)}` };
  }
  return { ok: true, output: result.result ?? "" };
}

function formatStderr(stderr: string): string {
  return stderr === "" ? "" : `\n${stderr}`;
}

function withoutOrchestratorSession(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const cleaned = { ...env };
  for (const name of ORCHESTRATOR_SESSION_VARIABLES) {
    delete cleaned[name];
  }
  return cleaned;
}
