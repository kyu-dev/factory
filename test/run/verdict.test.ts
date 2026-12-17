import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readVerdict } from "../../src/run/verdict.ts";
import { temporaryDirectory } from "../helpers.ts";

async function verdictFrom(content: string | null) {
  const path = join(temporaryDirectory(), "verdict.json");
  if (content !== null) {
    await writeFile(path, content);
  }
  return readVerdict(path);
}

describe("readVerdict", () => {
  it("reads a passing verdict without findings", async () => {
    expect(await verdictFrom('{ "pass": true }')).toEqual({ ok: true, verdict: { pass: true, findings: [] } });
  });

  it("reads findings", async () => {
    const reading = await verdictFrom('{ "pass": false, "findings": [{ "file": "src/x.ts", "line": 3, "issue": "bug" }] }');

    expect(reading).toEqual({
      ok: true,
      verdict: { pass: false, findings: [{ file: "src/x.ts", line: 3, issue: "bug" }] },
    });
  });

  it("reports a missing file", async () => {
    expect(await verdictFrom(null)).toEqual({ ok: false, problem: "the file does not exist" });
  });

  it("reports invalid JSON", async () => {
    const reading = await verdictFrom("{ pass: true }");

    expect(reading.ok).toBe(false);
    expect(!reading.ok && reading.problem).toMatch(/^the file is not valid JSON/);
  });

  it("requires findings when the verdict fails", async () => {
    expect(await verdictFrom('{ "pass": false, "findings": [] }')).toEqual({
      ok: false,
      problem: "the content does not match the schema (findings: must list at least one finding when pass is false)",
    });
  });

  it("reports schema violations with their path", async () => {
    const reading = await verdictFrom('{ "pass": "no", "findings": [{ "file": "a.ts" }] }');

    expect(reading.ok).toBe(false);
    expect(!reading.ok && reading.problem).toContain("pass:");
    expect(!reading.ok && reading.problem).toContain("findings.0.issue:");
  });
});
