import { readFile, realpath } from "node:fs/promises";
import { FactoryError, isNodeError } from "../errors.ts";
import type { HarnessRegistry } from "../harness/harness.ts";
import { findExecutable } from "../infra/executables.ts";
import { isDirectory } from "../infra/fs.ts";
import { findRepositoryRoot } from "../infra/git.ts";
import type { Factory } from "./factory.ts";
import { parseFactory, type ConfigIssue, type FactoryParseResult } from "./parse.ts";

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
    const summary = validation.errors.map(formatIssue).join("\n");
    throw new FactoryError("INVALID_CONFIG", `${path} is invalid:\n${summary}`, { errors: validation.errors });
  }
  return validation.factory;
}

export function formatIssue(issue: ConfigIssue): string {
  const location = issue.line === null ? "" : `line ${issue.line}:${issue.column}: `;
  const subject = issue.path === "" ? "" : `${issue.path} `;
  return `  ${location}${subject}${issue.message}`;
}

async function readFactorySource(path: string): Promise<string> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (isNodeError(error, "ENOENT")) {
      throw new FactoryError("PROJECT_NOT_FOUND", `No factory file at ${path}`);
    }
    throw error;
  }
}

async function checkEnvironment(
  factory: Factory,
  parsed: FactoryParseResult,
  harnesses: HarnessRegistry,
  env: NodeJS.ProcessEnv,
): Promise<ConfigIssue[]> {
  const errors: ConfigIssue[] = [];

  if (!(await isDirectory(factory.project))) {
    errors.push(parsed.issueAt(["project"], `directory ${factory.project} does not exist`));
  } else {
    const root = await findRepositoryRoot(factory.project);
    const project = await realpath(factory.project);
    if (root === null) {
      errors.push(parsed.issueAt(["project"], `${factory.project} is not inside a git repository`));
    } else if (root !== project) {
      errors.push(parsed.issueAt(["project"], `must be the root of the git repository (${root})`));
    }
  }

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
