import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { link, open, rm, stat, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { z } from "zod";
import { FactoryError, isNodeError } from "../errors.ts";
import { readTextIfExists } from "../infra/fs.ts";

const execFileAsync = promisify(execFile);

const ACQUIRE_ATTEMPTS = 5;
const GUARD_WAIT_MS = 50;
const GUARD_ATTEMPTS = 100;
const STALE_GUARD_AGE_MS = 30_000;

const lockOwnerSchema = z.object({
  pid: z.int().positive(),
  processStartedAt: z.string().nullable(),
  hostname: z.string(),
  token: z.string(),
  acquiredAt: z.string(),
});

export type LockOwner = z.output<typeof lockOwnerSchema>;

export interface LockFiles {
  lock: string;
  lockGuard: string;
}

export class RunLock {
  readonly owner: LockOwner;
  private readonly files: LockFiles;
  private readonly content: string;

  private constructor(files: LockFiles, owner: LockOwner, content: string) {
    this.files = files;
    this.owner = owner;
    this.content = content;
  }

  static async acquire(files: LockFiles): Promise<RunLock> {
    const owner = await currentProcessOwner();
    const content = `${JSON.stringify(owner)}\n`;

    for (let attempt = 0; attempt < ACQUIRE_ATTEMPTS; attempt += 1) {
      if (await createExclusively(files.lock, content)) {
        return new RunLock(files, owner, content);
      }
      const existing = await readTextIfExists(files.lock);
      if (existing === null) {
        continue;
      }
      const holder = parseOwner(existing);
      if (holder !== null && (await isOwnerAlive(holder))) {
        throw new FactoryError("RUN_LOCKED", `The run is already being executed by process ${holder.pid}`, {
          pid: holder.pid,
        });
      }
      await removeStaleLock(files, existing);
    }
    throw new FactoryError("RUN_LOCKED", `Could not acquire ${files.lock}: it keeps changing`);
  }

  async release(): Promise<void> {
    if ((await readTextIfExists(this.files.lock)) === this.content) {
      await rm(this.files.lock, { force: true });
    }
  }
}

export async function readLiveLockOwner(files: LockFiles): Promise<LockOwner | null> {
  const existing = await readTextIfExists(files.lock);
  if (existing === null) {
    return null;
  }
  const owner = parseOwner(existing);
  return owner !== null && (await isOwnerAlive(owner)) ? owner : null;
}

async function currentProcessOwner(): Promise<LockOwner> {
  return {
    pid: process.pid,
    processStartedAt: await processStartTime(process.pid),
    hostname: hostname(),
    token: randomUUID(),
    acquiredAt: new Date().toISOString(),
  };
}

async function createExclusively(path: string, content: string): Promise<boolean> {
  const temporaryPath = `${path}.${randomUUID()}.tmp`;
  await writeFile(temporaryPath, content, "utf8");
  try {
    await link(temporaryPath, path);
    return true;
  } catch (error) {
    if (isNodeError(error, "EEXIST")) {
      return false;
    }
    throw error;
  } finally {
    await rm(temporaryPath, { force: true });
  }
}

function parseOwner(content: string): LockOwner | null {
  try {
    const result = lockOwnerSchema.safeParse(JSON.parse(content));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

async function isOwnerAlive(owner: LockOwner): Promise<boolean> {
  if (owner.hostname !== hostname()) {
    return true;
  }
  try {
    process.kill(owner.pid, 0);
  } catch (error) {
    if (isNodeError(error, "ESRCH")) {
      return false;
    }
    if (!isNodeError(error, "EPERM")) {
      throw error;
    }
  }
  if (owner.processStartedAt === null) {
    return true;
  }
  return (await processStartTime(owner.pid)) === owner.processStartedAt;
}

async function processStartTime(pid: number): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync("ps", ["-o", "lstart=", "-p", String(pid)], {
      env: { ...process.env, LC_ALL: "C" },
    });
    const startedAt = stdout.trim();
    return startedAt === "" ? null : startedAt;
  } catch {
    return null;
  }
}

async function removeStaleLock(files: LockFiles, staleContent: string): Promise<void> {
  await acquireGuard(files.lockGuard);
  try {
    if ((await readTextIfExists(files.lock)) === staleContent) {
      await rm(files.lock, { force: true });
    }
  } finally {
    await rm(files.lockGuard, { force: true });
  }
}

async function acquireGuard(path: string): Promise<void> {
  for (let attempt = 0; attempt < GUARD_ATTEMPTS; attempt += 1) {
    try {
      const handle = await open(path, "wx");
      await handle.close();
      return;
    } catch (error) {
      if (!isNodeError(error, "EEXIST")) {
        throw error;
      }
    }
    if (await isStaleGuard(path)) {
      await rm(path, { force: true });
      continue;
    }
    await sleep(GUARD_WAIT_MS);
  }
  throw new FactoryError("RUN_LOCKED", `Timed out waiting for ${path}`);
}

async function isStaleGuard(path: string): Promise<boolean> {
  try {
    return Date.now() - (await stat(path)).mtimeMs > STALE_GUARD_AGE_MS;
  } catch (error) {
    if (isNodeError(error, "ENOENT")) {
      return false;
    }
    throw error;
  }
}
