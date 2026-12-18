import { describe, expect, it } from "vitest";
import { spanIdForExecution, traceEnvironment, traceIdForRun } from "../../src/run/trace-context.ts";

describe("trace context", () => {
  it("derives stable W3C ids from the run and the execution", () => {
    expect(traceIdForRun("20261218-113928-a9b4")).toMatch(/^[0-9a-f]{32}$/);
    expect(spanIdForExecution("20261218-113928-a9b4", 4)).toMatch(/^[0-9a-f]{16}$/);
    expect(traceIdForRun("20261218-113928-a9b4")).toBe(traceIdForRun("20261218-113928-a9b4"));
    expect(traceIdForRun("20261218-113928-a9b4")).not.toBe(traceIdForRun("20261218-113412-bf4e"));
    expect(spanIdForExecution("20261218-113928-a9b4", 4)).not.toBe(spanIdForExecution("20261218-113928-a9b4", 5));
  });

  it("gives both harness plugins the same parent", () => {
    const env = traceEnvironment("20261218-113928-a9b4", 4, "reviewer");
    const [, traceId, spanId] = env["CC_LANGFUSE_TRACEPARENT"]!.split("-");
    expect(env["LANGFUSE_PI_PARENT_TRACE_ID"]).toBe(traceId);
    expect(env["LANGFUSE_PI_PARENT_SPAN_ID"]).toBe(spanId);
    expect(env["LANGFUSE_PI_PARENT_SESSION_ID"]).toBe("20261218-113928-a9b4");
  });
});
