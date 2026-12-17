import { z } from "zod";

export const RUN_STATUSES = ["queued", "running", "succeeded", "failed", "interrupted", "abandoned"] as const;

export type RunStatus = (typeof RUN_STATUSES)[number];

export const FEEDBACK_KINDS = ["gate", "verdict", "error"] as const;

const feedbackSchema = z.object({
  source: z.string(),
  kind: z.enum(FEEDBACK_KINDS),
  body: z.string(),
});

const cursorSchema = z.object({
  index: z.int().nonnegative(),
  stepId: z.string(),
});

const workspaceSchema = z.object({
  path: z.string(),
  branch: z.string(),
  baseCommit: z.string(),
  ready: z.boolean(),
});

const sessionSchema = z.object({
  id: z.string(),
  started: z.boolean(),
});

const checkpointSchema = z.object({
  commit: z.string(),
  stepId: z.string(),
  createdAt: z.string(),
});

const runErrorSchema = z.object({
  message: z.string(),
  stepId: z.string().nullable(),
});

export const runStateSchema = z.object({
  version: z.literal(1),
  id: z.string(),
  project: z.string(),
  task: z.string(),
  status: z.enum(RUN_STATUSES),
  createdAt: z.string(),
  updatedAt: z.string(),
  finishedAt: z.string().nullable(),
  workspace: workspaceSchema.nullable(),
  setupCompleted: z.boolean(),
  cursor: cursorSchema.nullable(),
  executions: z.int().nonnegative(),
  failures: z.record(z.string(), z.int().nonnegative()),
  feedback: feedbackSchema.nullable(),
  commitMessage: z.string().nullable().default(null),
  sessions: z.record(z.string(), sessionSchema),
  checkpoints: z.array(checkpointSchema),
  error: runErrorSchema.nullable(),
});

export type RunState = z.output<typeof runStateSchema>;
export type Feedback = z.output<typeof feedbackSchema>;
export type FeedbackKind = Feedback["kind"];
export type Cursor = z.output<typeof cursorSchema>;
export type Workspace = z.output<typeof workspaceSchema>;
export type AgentSession = z.output<typeof sessionSchema>;
export type RunError = z.output<typeof runErrorSchema>;

export const TERMINAL_STATUSES: ReadonlySet<RunStatus> = new Set(["succeeded", "abandoned"]);

export function isResumable(status: RunStatus): boolean {
  return !TERMINAL_STATUSES.has(status);
}
