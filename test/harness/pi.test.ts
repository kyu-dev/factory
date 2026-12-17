import { describe, expect, it, vi } from "vitest";
import { PiHarness } from "../../src/harness/pi.ts";
import { createFakeBinary, invocation } from "./fake-binary.ts";

function assistantEnd(message: Record<string, unknown>): string {
  return `emit({ type: "message_end", message: ${JSON.stringify({ role: "assistant", content: [], ...message })} });`;
}

describe("PiHarness", () => {
  it("builds its arguments around a stable session id", () => {
    expect(new PiHarness().buildArguments(invocation("/w", { model: "sonnet", extraArgs: ["--thinking", "high"] }))).toEqual([
      "--mode",
      "json",
      "--session-id",
      "11111111-1111-4111-8111-111111111111",
      "--model",
      "sonnet",
      "--thinking",
      "high",
    ]);
  });

  it("returns the text of the last assistant message", async () => {
    const fake = await createFakeBinary(`
emit({ type: "session", version: 3, id: "s", cwd: "/w" });
${assistantEnd({ content: [{ type: "text", text: "first" }], stopReason: "toolUse" })}
emit({ type: "message_end", message: { role: "user", content: "x" } });
${assistantEnd({ content: [{ type: "thinking", thinking: "hmm" }, { type: "text", text: "done" }], stopReason: "stop" })}
emit({ type: "agent_settled", aborted: false });
`);
    const onSessionStarted = vi.fn();

    const result = await new PiHarness(fake.path).invoke(invocation(fake.directory, { onSessionStarted }));

    expect(result).toEqual({ ok: true, output: "done" });
    expect(onSessionStarted).toHaveBeenCalledOnce();
    expect((await fake.recorded()).stdin).toBe("do it");
  });

  it("reports failed assistant responses even when pi exits with 0", async () => {
    const fake = await createFakeBinary(assistantEnd({ stopReason: "error", errorMessage: "rate limited" }));

    expect(await new PiHarness(fake.path).invoke(invocation(fake.directory))).toEqual({
      ok: false,
      error: 'the assistant stopped with reason "error": rate limited',
    });
  });

  it("reports a non-zero exit", async () => {
    const fake = await createFakeBinary(`process.stderr.write("no model"); process.exit(1);`);

    expect(await new PiHarness(fake.path).invoke(invocation(fake.directory))).toEqual({
      ok: false,
      error: "pi ended with exit code 1\nno model",
    });
  });
});
