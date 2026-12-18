import { randomUUID } from "node:crypto";
import { appendFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { z } from "zod";
import { FactoryError, isNodeError } from "../errors.ts";

export async function orIfMissing<T, Fallback>(operation: Promise<T>, fallback: Fallback): Promise<T | Fallback> {
  try {
    return await operation;
  } catch (error) {
    if (isNodeError(error, "ENOENT")) {
      return fallback;
    }
    throw error;
  }
}

export function pathExists(path: string): Promise<boolean> {
  return orIfMissing(stat(path).then(() => true), false);
}

export function isDirectory(path: string): Promise<boolean> {
  return orIfMissing(stat(path).then((info) => info.isDirectory()), false);
}

export async function listDirectoryNames(path: string): Promise<string[]> {
  const entries = await orIfMissing(readdir(path, { withFileTypes: true }), []);
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}

export function readTextIfExists(path: string): Promise<string | null> {
  return orIfMissing(readFile(path, "utf8"), null);
}

export async function writeFileAtomic(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporaryPath = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporaryPath, content, "utf8");
    await rename(temporaryPath, path);
  } catch (error) {
    await rm(temporaryPath, { force: true });
    throw error;
  }
}

export async function writeJsonAtomic(path: string, value: unknown): Promise<void> {
  await writeFileAtomic(path, `${JSON.stringify(value, null, 2)}\n`);
}

export async function appendJsonLine(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await appendFile(path, `${JSON.stringify(value)}\n`, "utf8");
}

export function parseJsonOrUndefined(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

export async function readJsonFile<Schema extends z.ZodType>(
  path: string,
  schema: Schema,
): Promise<z.output<Schema>> {
  const content = await readFile(path, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch (error) {
    throw new FactoryError("INVALID_STATE", `${path} is not valid JSON: ${(error as Error).message}`);
  }
  const result = schema.safeParse(parsed);
  if (!result.success) {
    throw new FactoryError("INVALID_STATE", `${path} does not match the expected format: ${result.error.message}`);
  }
  return result.data;
}
