export const HARNESS_NAMES = ["claude-code", "pi"] as const;

export type HarnessName = (typeof HARNESS_NAMES)[number];

export interface HarnessSession {
  id: string;
  resume: boolean;
}

export interface HarnessLogFiles {
  events: string;
  stderr: string;
}

export interface HarnessInvocation {
  prompt: string;
  cwd: string;
  session: HarnessSession;
  model: string | null;
  extraArgs: readonly string[];
  additionalDirectories: readonly string[];
  env: NodeJS.ProcessEnv;
  logs: HarnessLogFiles;
  signal: AbortSignal;
  timeoutMs: number;
  onSessionStarted: () => void;
}

export type HarnessResult = { ok: true; output: string } | { ok: false; error: string };

export interface Harness {
  readonly name: HarnessName;
  readonly binary: string;
  invoke(invocation: HarnessInvocation): Promise<HarnessResult>;
}

export type HarnessRegistry = ReadonlyMap<HarnessName, Harness>;
