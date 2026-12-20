import { rm, writeFile } from "node:fs/promises";
import { readTextIfExists } from "../infra/fs.js";

export class RunLockedError extends Error {
  readonly pid: number;

  constructor(pid: number) {
    super(`The run is already being executed by process ${pid}`);
    this.name = "RunLockedError";
    this.pid = pid;
  }
}

export class RunLock {
  private readonly file: string;
  private readonly content: string;

  private constructor(file: string, content: string) {
    this.file = file;
    this.content = content;
  }

  static async acquire(file: string): Promise<RunLock> {
    const content = `${process.pid}\n`;
    if (await createExclusively(file, content)) return new RunLock(file, content);

    const existing = await readTextIfExists(file);
    const holder = liveHolder(existing);
    if (holder !== null) throw new RunLockedError(holder);

    if ((await readTextIfExists(file)) === existing) await rm(file, { force: true });
    if (await createExclusively(file, content)) return new RunLock(file, content);
    throw new Error(`Could not acquire ${file}: another process took it`);
  }

  async release() {
    if ((await readTextIfExists(this.file)) === this.content) await rm(this.file, { force: true });
  }
}

export async function readLockHolder(file: string): Promise<number | null> {
  return liveHolder(await readTextIfExists(file));
}

function liveHolder(content: string | null): number | null {
  const pid = Number.parseInt(content ?? "", 10);
  return isProcessAlive(pid) ? pid : null;
}

async function createExclusively(file: string, content: string): Promise<boolean> {
  try {
    await writeFile(file, content, { flag: "wx" });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
