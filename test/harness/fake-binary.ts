import { chmod, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { HarnessInvocation } from "../../src/harness/harness.ts";
import { temporaryDirectory } from "../helpers.ts";

export interface FakeBinary {
  path: string;
  directory: string;
  recorded: () => Promise<{ args: string[]; env: Record<string, string>; stdin: string }>;
}

export async function createFakeBinary(script: string): Promise<FakeBinary> {
  const directory = temporaryDirectory();
  const path = join(directory, "fake-harness");
  const recordPath = join(directory, "record.json");
  const source = `#!/usr/bin/env node
const fs = require("node:fs");
const stdin = fs.readFileSync(0, "utf8");
fs.writeFileSync(${JSON.stringify(recordPath)}, JSON.stringify({ args: process.argv.slice(2), env: process.env, stdin }));
const emit = (event) => process.stdout.write(JSON.stringify(event) + "\\n");
${script}
`;
  await writeFile(path, source);
  await chmod(path, 0o755);
  return {
    path,
    directory,
    recorded: async () =>
      JSON.parse(await readFile(recordPath, "utf8")) as { args: string[]; env: Record<string, string>; stdin: string },
  };
}

export function invocation(directory: string, overrides: Partial<HarnessInvocation> = {}): HarnessInvocation {
  return {
    prompt: "do it",
    cwd: directory,
    session: { id: "11111111-1111-4111-8111-111111111111", resume: false },
    model: null,
    extraArgs: [],
    additionalDirectories: [],
    env: { PATH: process.env["PATH"] ?? "" },
    logs: { events: join(directory, "events.jsonl"), stderr: join(directory, "stderr.log") },
    signal: new AbortController().signal,
    timeoutMs: 60_000,
    onSessionStarted: () => undefined,
    ...overrides,
  };
}
