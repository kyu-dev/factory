import { createHash } from "node:crypto";

const TRACE_ID_LENGTH = 32;
const SPAN_ID_LENGTH = 16;
const TRACE_TAG = "factory";

export function traceIdForRun(runId: string): string {
  return digest(runId).slice(0, TRACE_ID_LENGTH);
}

export function spanIdForExecution(runId: string, execution: number): string {
  return digest(`${runId}:${execution}`).slice(0, SPAN_ID_LENGTH);
}

export function traceEnvironment(runId: string, execution: number, agentName: string): NodeJS.ProcessEnv {
  const traceId = traceIdForRun(runId);
  const spanId = spanIdForExecution(runId, execution);
  return {
    CC_LANGFUSE_TRACEPARENT: `00-${traceId}-${spanId}-01`,
    CC_LANGFUSE_TRACE_TAGS: `${TRACE_TAG},${agentName}`,
    LANGFUSE_PI_PARENT_TRACE_ID: traceId,
    LANGFUSE_PI_PARENT_SPAN_ID: spanId,
    LANGFUSE_PI_PARENT_SESSION_ID: runId,
  };
}

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
