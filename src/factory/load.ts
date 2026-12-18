import { realpath } from "node:fs/promises";
import { FactoryError } from "../errors.ts";
import type { HarnessRegistry } from "../harness/harness.ts";
import { findExecutable } from "../infra/executables.ts";
import { isDirectory, readTextIfExists } from "../infra/fs.ts";
import { findRepositoryRoot } from "../infra/git.ts";
import type { Factory } from "./factory.ts";
import { formatIssue, type ConfigIssue } from "./issues.ts";
import { parseFactory, type FactoryParseResult } from "./parse.ts";

export interface FactoryValidation {
  factory: Factory | null;
  errors: ConfigIssue[];
  warnings: ConfigIssue[];
}

export async function validateFactoryFile(
  path: string,
  harnesses: HarnessRegistry,
  env: NodeJS.ProcessEnv,
): Promise<FactoryValidation> {
  const parsed = parseFactory(await readFactorySource(path));
  if (parsed.factory === null) {
    return { factory: null, errors: parsed.errors, warnings: parsed.warnings };
  }
  const environmentErrors = await checkEnvironment(parsed.factory, parsed, harnesses, env);
  return {
    factory: environmentErrors.length === 0 ? parsed.factory : null,
    errors: environmentErrors,
    warnings: parsed.warnings,
  };
}

export async function loadFactory(path: string, harnesses: HarnessRegistry, env: NodeJS.ProcessEnv): Promise<Factory> {
  const validation = await validateFactoryFile(path, harnesses, env);
  if (validation.factory === null) {
    const summary = validation.errors.map((issue) => `  ${formatIssue(issue)}`).join("\n");
    throw new FactoryError("INVALID_CONFIG", `${path} is invalid:\n${summary}`, { errors: validation.errors });
  }
  return validation.factory;
}

async function readFactorySource(path: string): Promise<string> {
  const source = await readTextIfExists(path);
  if (source === null) {
    throw new FactoryError("PROJECT_NOT_FOUND", `No factory file at ${path}`);
  }
  return source;
}

async function checkEnvironment(
  factory: Factory,
  parsed: FactoryParseResult,
  harnesses: HarnessRegistry,
  env: NodeJS.ProcessEnv,
): Promise<ConfigIssue[]> {
  return [
    ...(await projectDirectoryIssues(factory, parsed)),
    ...(await harnessAvailabilityIssues(factory, parsed, harnesses, env)),
  ];
}

async function projectDirectoryIssues(factory: Factory, parsed: FactoryParseResult): Promise<ConfigIssue[]> {
  if (!(await isDirectory(factory.project))) {
    return [parsed.issueAt(["project"], `directory ${factory.project} does not exist`)];
  }
  const root = await findRepositoryRoot(factory.project);
  const project = await realpath(factory.project);
  if (root === null) {
    return [parsed.issueAt(["project"], `${factory.project} is not inside a git repository`)];
  }
  if (root !== project) {
    return [parsed.issueAt(["project"], `must be the root of the git repository (${root})`)];
  }
  return [];
}

async function harnessAvailabilityIssues(
  factory: Factory,
  parsed: FactoryParseResult,
  harnesses: HarnessRegistry,
  env: NodeJS.ProcessEnv,
): Promise<ConfigIssue[]> {
  const errors: ConfigIssue[] = [];
  const reported = new Set<string>();
  for (const step of factory.flow) {
    if (step.kind !== "agent" || reported.has(step.agent.name)) {
      continue;
    }
    reported.add(step.agent.name);
    const harness = harnesses.get(step.agent.harness);
    if (harness === undefined) {
      errors.push(parsed.issueAt(["agents", step.agent.name, "harness"], `harness "${step.agent.harness}" is not available`));
    } else if ((await findExecutable(harness.binary, env)) === null) {
      errors.push(
        parsed.issueAt(
          ["agents", step.agent.name, "harness"],
          `"${harness.binary}" (needed by harness ${harness.name}) was not found in PATH`,
        ),
      );
    }
  }
  return errors;
}
