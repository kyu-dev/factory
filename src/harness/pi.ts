import { z } from "zod";
import { describeExit, type ProcessResult } from "../infra/process.js";
import { Harness, type HarnessInvocation, type HarnessResult } from "./harness.js";
import { runJsonLinesCommand } from "./stream.js";

const FAILED_STOP_REASONS = new Set(["error", "aborted", "length"]);

const sessionHeaderSchema = z.object({
  type: z.literal("session"),
});

const assistantMessageEndSchema = z.object({
  type: z.literal("message_end"),
  message: z.object({
    role: z.literal("assistant"),
    content: z.array(z.object({ type: z.string(), text: z.string().optional() })).default([]),
    stopReason: z.string(),
    errorMessage: z.string().optional(),
  }),
});

type AssistantMessage = z.output<typeof assistantMessageEndSchema>["message"];

export class PiHarness extends Harness {
  private readonly binary: string;

  constructor(binary = "pi") {
    super();
    this.binary = binary;
  }

  async invoke(invocation: HarnessInvocation): Promise<HarnessResult> {
    let lastAssistantMessage: AssistantMessage | null = null;
    const { process: processResult, stderrTail } = await runJsonLinesCommand({
      command: this.binary,
      args: this.buildArguments(invocation),
      invocation,
      onEvent: (event) => {
        if (sessionHeaderSchema.safeParse(event).success) {
          invocation.onSessionStarted();
          return;
        }
        const parsed = assistantMessageEndSchema.safeParse(event);
        if (parsed.success) lastAssistantMessage = parsed.data.message;
      },
    });
    return interpret(lastAssistantMessage, processResult, stderrTail);
  }

  private buildArguments(invocation: HarnessInvocation): string[] {
    const { session, model } = invocation;
    return [
      "--mode",
      "json",
      "--session-id",
      session.id,
      ...(model === undefined ? [] : ["--model", model]),
    ];
  }
}

function interpret(
  message: AssistantMessage | null,
  processResult: ProcessResult,
  stderrTail: string,
): HarnessResult {
  const stderr = stderrTail === "" ? "" : `\n${stderrTail}`;
  if (processResult.exitCode !== 0) {
    return { ok: false, error: `pi ended with ${describeExit(processResult)}${stderr}` };
  }
  if (message === null) {
    return { ok: false, error: `pi produced no assistant message${stderr}` };
  }
  if (FAILED_STOP_REASONS.has(message.stopReason)) {
    const details = message.errorMessage === undefined ? "" : `: ${message.errorMessage}`;
    return { ok: false, error: `pi stopped with reason "${message.stopReason}"${details}` };
  }
  const output = message.content
    .flatMap((block) => (block.type === "text" && block.text !== undefined ? [block.text] : []))
    .join("\n");
  return { ok: true, output };
}
