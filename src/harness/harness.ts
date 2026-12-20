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
  model?: string | undefined;
  session: HarnessSession;
  additionalDirectories: readonly string[];
  logs: HarnessLogFiles;
  signal: AbortSignal;
  onSessionStarted: () => void;
}

export type HarnessResult = { ok: true; output: string } | { ok: false; error: string };

export abstract class Harness {
  abstract invoke(invocation: HarnessInvocation): Promise<HarnessResult>;
}
