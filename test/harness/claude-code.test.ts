import { readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import { AbortedError } from "../../src/errors.ts";
import { ClaudeCodeHarness } from "../../src/harness/claude-code.ts";
import { temporaryDirectory } from "../helpers.ts";
import { createFakeBinary, invocation } from "./fake-binary.ts";

const SUCCESS = `
emit({ type: "system", subtype: "init", session_id: "s" });
emit({ type: "assistant", message: { content: [{ type: "text", text: "working" }] } });
emit({ type: "result", subtype: "success", is_error: false, result: "all done", session_id: "s" });
`;

describe("ClaudeCodeHarness", () => {
  it("builds the arguments of a new session and of a resumed one", () => {
    const harness = new ClaudeCodeHarness();
    const base = invocation("/w", { model: "opus", additionalDirectories: ["/runs/1"], extraArgs: ["--effort", "high"] });

    expect(harness.buildArguments(base)).toEqual([
      "--print",
      "--output-format",
      "stream-json",
      "--verbose",
      "--permission-mode",
      "bypassPermissions",
      "--session-id",
      "11111111-1111-4111-8111-111111111111",
      "--model",
      "opus",
      "--add-dir",
      "/runs/1",
      "--effort",
      "high",
    ]);
    expect(harness.buildArguments({ ...base, session: { id: "x", resume: true } })).toContain("--resume");
  });

  it("returns the final result and reports the session start", async () => {
    const fake = await createFakeBinary(SUCCESS);
    const onSessionStarted = vi.fn();

    const result = await new ClaudeCodeHarness(fake.path).invoke(invocation(fake.directory, { onSessionStarted }));

    expect(result).toEqual({ ok: true, output: "all done" });
    expect(onSessionStarted).toHaveBeenCalledOnce();
    expect((await fake.recorded()).stdin).toBe("do it");
    expect(await readFile(`${fake.directory}/events.jsonl`, "utf8")).toContain('"subtype":"success"');
  });

  it("does not leak the session variables of an orchestrating Claude Code", async () => {
    const fake = await createFakeBinary(SUCCESS);
    const env = { PATH: process.env["PATH"] ?? "", CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "parent", KEEP_ME: "yes" };

    await new ClaudeCodeHarness(fake.path).invoke(invocation(fake.directory, { env }));

    const recorded = await fake.recorded();
    expect(recorded.env["KEEP_ME"]).toBe("yes");
    expect(recorded.env["CLAUDECODE"]).toBeUndefined();
    expect(recorded.env["CLAUDE_CODE_SESSION_ID"]).toBeUndefined();
  });

  it("reports error results", async () => {
    const fake = await createFakeBinary(`
emit({ type: "result", subtype: "error_max_turns", is_error: true, errors: ["Reached max turns"] });
process.exit(1);
`);

    expect(await new ClaudeCodeHarness(fake.path).invoke(invocation(fake.directory))).toEqual({
      ok: false,
      error: "error_max_turns: Reached max turns",
    });
  });

  it("reports a process that ends without a result", async () => {
    const fake = await createFakeBinary(`process.stderr.write("Credit balance is too low"); process.exit(2);`);

    expect(await new ClaudeCodeHarness(fake.path).invoke(invocation(fake.directory))).toEqual({
      ok: false,
      error: "claude ended (exit code 2) without a result\nCredit balance is too low",
    });
  });

  it("fails clearly when the binary is missing", async () => {
    const harness = new ClaudeCodeHarness("/nonexistent/claude");

    await expect(harness.invoke(invocation(temporaryDirectory()))).rejects.toMatchObject({ code: "HARNESS_UNAVAILABLE" });
  });

  it("stops the process when aborted", async () => {
    const fake = await createFakeBinary(`emit({ type: "system", subtype: "init", session_id: "s" }); setInterval(() => {}, 1000);`);
    const controller = new AbortController();
    const pending = new ClaudeCodeHarness(fake.path).invoke(
      invocation(fake.directory, { signal: controller.signal, onSessionStarted: () => controller.abort() }),
    );

    await expect(pending).rejects.toBeInstanceOf(AbortedError);
  });

  it("stops the process and fails when it runs past its timeout", async () => {
    const fake = await createFakeBinary(`emit({ type: "system", subtype: "init", session_id: "s" }); setInterval(() => {}, 1000);`);

    const result = await new ClaudeCodeHarness(fake.path).invoke(invocation(fake.directory, { timeoutMs: 200 }));

    expect(result).toEqual({ ok: false, error: "claude timed out after 1s" });
  });
});
