import { readTextIfExists } from "../infra/fs.js";
import { commitAll } from "../infra/git.js";

export const FALLBACK_COMMIT_MESSAGE = "factory: checkpoint";

export async function commit(worktree: string, messageFile: string): Promise<string | null> {
  const message = (await readTextIfExists(messageFile))?.trim() || FALLBACK_COMMIT_MESSAGE;
  return commitAll(worktree, message);
}
