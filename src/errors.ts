export type ErrorCode =
  | "USAGE"
  | "NOT_A_GIT_REPOSITORY"
  | "PROJECT_NOT_FOUND"
  | "PROJECT_EXISTS"
  | "AMBIGUOUS_PROJECT"
  | "RUN_NOT_FOUND"
  | "INVALID_CONFIG"
  | "INVALID_STATE"
  | "RUN_LOCKED"
  | "RUN_NOT_RUNNING"
  | "RUN_NOT_RESUMABLE"
  | "RUN_NOT_FINISHED"
  | "FLOW_CHANGED"
  | "RECURSIVE_RUN"
  | "HARNESS_UNAVAILABLE"
  | "GIT_FAILED"
  | "DETACH_FAILED"
  | "INTERNAL";

export class FactoryError extends Error {
  readonly code: ErrorCode;
  readonly details: Readonly<Record<string, unknown>> | undefined;

  constructor(code: ErrorCode, message: string, details?: Readonly<Record<string, unknown>>) {
    super(message);
    this.name = "FactoryError";
    this.code = code;
    this.details = details;
  }
}

export class AbortedError extends Error {
  constructor() {
    super("Aborted");
    this.name = "AbortedError";
  }
}

export function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new AbortedError();
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function isNodeError(error: unknown, code: string): boolean {
  return error instanceof Error && (error as NodeJS.ErrnoException).code === code;
}
