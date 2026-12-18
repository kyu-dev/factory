import { spawnSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readLiveLockOwner, RunLock } from "../../src/run/lock.ts";
import { temporaryDirectory } from "../helpers.ts";

function lockFiles() {
  const root = temporaryDirectory();
  return { lock: join(root, "lock"), lockGuard: join(root, "lock.guard") };
}

function deadPid(): number {
  const child = spawnSync(process.execPath, ["-e", ""]);
  return child.pid;
}

async function writeOwner(path: string, owner: Record<string, unknown>): Promise<void> {
  await writeFile(path, JSON.stringify({ token: "t", acquiredAt: "2026-01-01T00:00:00.000Z", ...owner }));
}

describe("RunLock", () => {
  it("is exclusive while held and released afterwards", async () => {
    const files = lockFiles();
    const lock = await RunLock.acquire(files);

    expect((await readLiveLockOwner(files))?.pid).toBe(process.pid);
    await expect(RunLock.acquire(files)).rejects.toMatchObject({ code: "RUN_LOCKED" });

    await lock.release();
    expect(await readLiveLockOwner(files)).toBeNull();
    await (await RunLock.acquire(files)).release();
  });

  it("takes over a lock whose process is gone", async () => {
    const files = lockFiles();
    await writeOwner(files.lock, { pid: deadPid(), processStartedAt: null });

    expect(await readLiveLockOwner(files)).toBeNull();
    const lock = await RunLock.acquire(files);
    expect(lock.owner.pid).toBe(process.pid);
    await lock.release();
  });

  it("takes over a dead lock written under another host name", async () => {
    const files = lockFiles();
    await writeOwner(files.lock, { pid: deadPid(), processStartedAt: null, hostname: "laptop.other-network" });

    expect(await readLiveLockOwner(files)).toBeNull();
    await (await RunLock.acquire(files)).release();
  });

  it("takes over a lock whose pid was reused by another process", async () => {
    const files = lockFiles();
    await writeOwner(files.lock, { pid: process.pid, processStartedAt: "Thu Jan  1 00:00:00 1970" });

    expect(await readLiveLockOwner(files)).toBeNull();
    await (await RunLock.acquire(files)).release();
  });

  it("takes over an unreadable lock", async () => {
    const files = lockFiles();
    await writeFile(files.lock, "garbage");

    await (await RunLock.acquire(files)).release();
  });

  it("does not release a lock it no longer owns", async () => {
    const files = lockFiles();
    const lock = await RunLock.acquire(files);
    await writeOwner(files.lock, { pid: process.pid, processStartedAt: null, token: "someone-else" });

    await lock.release();

    expect(JSON.parse(await readFile(files.lock, "utf8"))).toMatchObject({ token: "someone-else" });
  });

  it("lets a single contender win when several acquire at once", async () => {
    const files = lockFiles();
    await writeOwner(files.lock, { pid: deadPid(), processStartedAt: null });

    const attempts = await Promise.allSettled(Array.from({ length: 8 }, () => RunLock.acquire(files)));

    expect(attempts.filter((attempt) => attempt.status === "fulfilled")).toHaveLength(1);
    expect(attempts.filter((attempt) => attempt.status === "rejected")).toHaveLength(7);
  });
});
