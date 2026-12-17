import { z } from "zod";
import { describeExit, succeeded, type ProcessResult } from "../infra/process.ts";
import type { Harness, HarnessInvocation, HarnessResult } from "./harness.ts";
import { runJsonStreamingHarness } from "./stream.ts";

const FAILED_STOP_REASONS = new Set(["error", "aborted", "length"]);

const sessionHeaderSchema = z.object({
  type: z.literal("session"),
  id: z.string(),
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

export class PiHarness implements Harness {
  readonly name = "pi";
  readonly binary: string;

  constructor(binary = "pi") {
    this.binary = binary;
  }

  async invoke(invocation: HarnessInvocation): Promise<HarnessResult> {
    let lastAssistantMessage: AssistantMessage | null = null;
    const { process: processResult, stderr } = await runJsonStreamingHarness({
      binary: this.binary,
      args: this.buildArguments(invocation),
      invocation,
      env: invocation.env,
      onEvent: (event) => {
        if (sessionHeaderSchema.safeParse(event).success) {
          invocation.onSessionStarted();
          return;
        }
        const parsed = assistantMessageEndSchema.safeParse(event);
        if (parsed.success) {
          lastAssistantMessage = parsed.data.message;
        }
      },
    });
    return interpret(lastAssistantMessage, processResult, stderr);
  }

  buildArguments(invocation: HarnessInvocation): string[] {
    const args = ["--mode", "json", "--session-id", invocation.session.id];
    if (invocation.model !== null) {
      args.push("--model", invocation.model);
    }
    args.push(...invocation.extraArgs);
    return args;
  }
}

function interpret(message: AssistantMessage | null, processResult: ProcessResult, stderr: string): HarnessResult {
  const exit = describeExit(processResult);
  if (!succeeded(processResult)) {
    return { ok: false, error: `pi ended with ${exit}${stderr === "" ? "" : `\n${stderr}`}` };
  }
  if (message === null) {
    return { ok: false, error: `pi produced no assistant message${stderr === "" ? "" : `\n${stderr}`}` };
  }
  if (FAILED_STOP_REASONS.has(message.stopReason)) {
    const details = message.errorMessage === undefined ? "" : `: ${message.errorMessage}`;
    return { ok: false, error: `the assistant stopped with reason "${message.stopReason}"${details}` };
  }
  const output = message.content
    .filter((block) => block.type === "text" && block.text !== undefined)
    .map((block) => block.text)
    .join("\n");
  return { ok: true, output };
}
