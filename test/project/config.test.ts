import { describe, expect, it } from "vitest";
import { parseProjectConfig } from "../../src/project/config.ts";
import { buildPipeline } from "../../src/run/pipeline.ts";

const VALID = {
  project: "/repo",
  setup: ["npm ci"],
  checks: ["npm test"],
  coder: { harness: "claude-code", timeout: "2h" },
  reviewer: { harness: "pi", timeout: "30m" },
};

describe("parseProjectConfig", () => {
  it("accepts a strict project.json and applies the defaults", () => {
    const parsed = parseProjectConfig(JSON.stringify({ project: "/repo", setup: [], checks: ["npm test"], coder: { harness: "pi" } }));

    expect(parsed.errors).toEqual([]);
    expect(parsed.config?.maxIterations).toBe(3);
    expect(parsed.config?.coder.args).toEqual([]);
    expect(parsed.config?.reviewer).toBeUndefined();
    expect(buildPipeline(parsed.config!).steps.map((step) => step.id)).toEqual(["coder", "checks"]);
  });

  it("rejects unknown keys, bad durations and a relative project path", () => {
    const source = JSON.stringify(
      {
        ...VALID,
        on_fail: "coder",
        coder: { harness: "claude-code", timeout: "nope", extra: true },
        project: "repo",
        maxIterations: 0,
      },
      null,
      2,
    );

    const errors = parseProjectConfig(source).errors.map(({ path, message }) => ({ path, message }));

    expect(errors).toEqual(
      expect.arrayContaining([
        { path: "project", message: "must be an absolute path" },
        { path: "coder.timeout", message: "must be a duration such as 90s, 30m or 2h" },
        { path: "coder.extra", message: 'unknown key "extra"' },
        { path: "on_fail", message: 'unknown key "on_fail"' },
        { path: "maxIterations", message: "must be a positive integer" },
      ]),
    );
  });

  it("accepts instructions and rejects an empty one", () => {
    const accepted = parseProjectConfig(
      JSON.stringify({
        ...VALID,
        coder: { harness: "claude-code", instructions: "  Use the grilling skill.  " },
        reviewer: { harness: "pi", instructions: "Block on missing tests." },
      }),
    );

    expect(accepted.errors).toEqual([]);
    expect(accepted.config?.coder.instructions).toBe("Use the grilling skill.");
    expect(accepted.config?.reviewer?.instructions).toBe("Block on missing tests.");

    const empty = parseProjectConfig(JSON.stringify({ ...VALID, coder: { harness: "claude-code", instructions: "" } }));
    const blank = parseProjectConfig(JSON.stringify({ ...VALID, reviewer: { harness: "pi", instructions: "   " } }));

    expect(empty.errors.map(({ path, message }) => ({ path, message }))).toEqual([
      { path: "coder.instructions", message: "must not be empty" },
    ]);
    expect(blank.errors.map(({ path, message }) => ({ path, message }))).toEqual([
      { path: "reviewer.instructions", message: "must not be empty" },
    ]);
  });

  it("rejects invalid JSON", () => {
    expect(parseProjectConfig("{").errors).toEqual([
      expect.objectContaining({ path: "", message: expect.stringContaining("invalid JSON") }),
    ]);
  });
});
