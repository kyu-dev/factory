import type { ErrorCode } from "../errors.ts";
import type { RunStatus } from "../run/state.ts";

export const ExitCode = {
  success: 0,
  runFailed: 1,
  usage: 2,
  invalidConfig: 3,
  notFound: 4,
  conflict: 5,
  interrupted: 6,
  environment: 7,
  internal: 70,
} as const;

export type ExitCodeValue = (typeof ExitCode)[keyof typeof ExitCode];

const ERROR_EXIT_CODES: Record<ErrorCode, ExitCodeValue> = {
  USAGE: ExitCode.usage,
  INVALID_CONFIG: ExitCode.invalidConfig,
  HARNESS_UNAVAILABLE: ExitCode.invalidConfig,
  NOT_A_GIT_REPOSITORY: ExitCode.notFound,
  PROJECT_NOT_FOUND: ExitCode.notFound,
  RUN_NOT_FOUND: ExitCode.notFound,
  PROJECT_EXISTS: ExitCode.conflict,
  AMBIGUOUS_PROJECT: ExitCode.conflict,
  RUN_LOCKED: ExitCode.conflict,
  RUN_NOT_RUNNING: ExitCode.conflict,
  RUN_NOT_RESUMABLE: ExitCode.conflict,
  RUN_NOT_FINISHED: ExitCode.conflict,
  FLOW_CHANGED: ExitCode.conflict,
  RECURSIVE_RUN: ExitCode.conflict,
  GIT_FAILED: ExitCode.environment,
  INVALID_STATE: ExitCode.environment,
  DETACH_FAILED: ExitCode.environment,
  INTERNAL: ExitCode.internal,
};

export function exitCodeForError(code: ErrorCode): ExitCodeValue {
  return ERROR_EXIT_CODES[code];
}

export function exitCodeForRunStatus(status: RunStatus): ExitCodeValue {
  switch (status) {
    case "succeeded":
    case "queued":
    case "running":
      return ExitCode.success;
    case "failed":
    case "abandoned":
      return ExitCode.runFailed;
    case "interrupted":
      return ExitCode.interrupted;
  }
}
