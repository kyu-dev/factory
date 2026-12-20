import { readTextIfExists } from "../infra/fs.js";
import { commitAll } from "../infra/git.js";

export const FALLBACK_COMMIT_MESSAGE = "factory: checkpoint";

export interface CommitResult {
  commit: string | null;
  message: string;
}

export async function commit(worktree: string, messageFile: string): Promise<CommitResult> {
  const message = (await readTextIfExists(messageFile))?.trim() || FALLBACK_COMMIT_MESSAGE;
  return { commit: await commitAll(worktree, message), message };
}
