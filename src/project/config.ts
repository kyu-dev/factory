import { isAbsolute } from "node:path";
import { realpath } from "node:fs/promises";
import { z } from "zod";
import { FactoryError } from "../errors.ts";
import { HARNESS_NAMES, type HarnessRegistry } from "../harness/harness.ts";
import { formatDuration, parseDuration } from "../infra/duration.ts";
import { findExecutable } from "../infra/executables.ts";
import { isDirectory, readTextIfExists } from "../infra/fs.ts";
import { findRepositoryRoot } from "../infra/git.ts";

export const MAX_TIMEOUT_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_MAX_ITERATIONS = 3;

const DURATION_HINT = "must be a duration such as 90s, 30m or 2h";

const nonEmptyString = z.string().trim().min(1, { error: "must not be empty" });

const durationSchema = z.string({ error: DURATION_HINT }).transform((text, context) => {
  const ms = parseDuration(text);
  if (ms === null || ms === 0) {
    context.addIssue({ code: "custom", message: DURATION_HINT });
    return z.NEVER;
  }
  if (ms > MAX_TIMEOUT_MS) {
    context.addIssue({ code: "custom", message: `must be at most ${formatDuration(MAX_TIMEOUT_MS)}` });
    return z.NEVER;
  }
  return ms;
});

const harnessConfigSchema = z
  .object({
    harness: z.enum(HARNESS_NAMES, { error: `must be one of: ${HARNESS_NAMES.join(", ")}` }),
    model: nonEmptyString.optional(),
    args: z.array(z.string({ error: "must be a string" }), { error: "must be a list of strings" }).default([]),
    timeout: durationSchema.optional(),
    instructions: nonEmptyString.optional(),
  })
  .strict();

export const projectConfigSchema = z
  .object({
    project: z.string({ error: "must be the absolute path of the repository" }).refine(isAbsolute, { error: "must be an absolute path" }),
    setup: z.array(nonEmptyString, { error: "must be a list of shell commands" }),
    checks: z.array(nonEmptyString, { error: "must be a list of shell commands" }),
    coder: harnessConfigSchema,
    reviewer: harnessConfigSchema.optional(),
    maxIterations: z.int({ error: "must be a positive integer" }).positive({ error: "must be a positive integer" }).default(DEFAULT_MAX_ITERATIONS),
  })
  .strict();

export type ProjectConfig = z.output<typeof projectConfigSchema>;
export type HarnessConfig = z.output<typeof harnessConfigSchema>;

export interface ConfigIssue {
  path: string;
  line: number | null;
  column: number | null;
  message: string;
}

export interface ProjectValidation {
  config: ProjectConfig | null;
  errors: ConfigIssue[];
  warnings: ConfigIssue[];
}

const EMPTY_CHECKS_WARNING = "is empty: the run commits the coder's work without running a check";

export function parseProjectConfig(source: string): { config: ProjectConfig | null; errors: ConfigIssue[] } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch (error) {
    return { config: null, errors: [{ path: "", line: 1, column: 1, message: `invalid JSON: ${(error as Error).message}` }] };
  }
  const result = projectConfigSchema.safeParse(parsed);
  if (!result.success) {
    return { config: null, errors: zodIssues(source, result.error) };
  }
  return { config: result.data, errors: [] };
}

export function configWarnings(config: ProjectConfig, source: string): ConfigIssue[] {
  if (config.checks.length > 0) {
    return [];
  }
  return [issueAt(source, ["checks"], EMPTY_CHECKS_WARNING)];
}

export function formatIssue(issue: ConfigIssue): string {
  const location = issue.line === null ? "" : `line ${issue.line}:${issue.column} `;
  const path = issue.path === "" ? "" : `${issue.path}: `;
  return `${location}${path}${issue.message}`;
}

export async function validateProjectFile(
  path: string,
  harnesses: HarnessRegistry,
  env: NodeJS.ProcessEnv,
): Promise<ProjectValidation> {
  const source = await readProjectSource(path);
  const parsed = parseProjectConfig(source);
  if (parsed.config === null) {
    return { config: null, errors: parsed.errors, warnings: [] };
  }
  const errors = await environmentIssues(parsed.config, source, harnesses, env);
  return {
    config: errors.length === 0 ? parsed.config : null,
    errors,
    warnings: configWarnings(parsed.config, source),
  };
}

export async function loadProjectConfig(path: string, harnesses: HarnessRegistry, env: NodeJS.ProcessEnv): Promise<ProjectConfig> {
  const validation = await validateProjectFile(path, harnesses, env);
  if (validation.config === null) {
    const summary = validation.errors.map((issue) => `  ${formatIssue(issue)}`).join("\n");
    throw new FactoryError("INVALID_CONFIG", `${path} is invalid:\n${summary}`, { errors: validation.errors });
  }
  return validation.config;
}

async function readProjectSource(path: string): Promise<string> {
  const source = await readTextIfExists(path);
  if (source === null) {
    throw new FactoryError("PROJECT_NOT_FOUND", `No project file at ${path}`);
  }
  return source;
}

async function environmentIssues(
  config: ProjectConfig,
  source: string,
  harnesses: HarnessRegistry,
  env: NodeJS.ProcessEnv,
): Promise<ConfigIssue[]> {
  return [...(await projectDirectoryIssues(config, source)), ...(await harnessIssues(config, source, harnesses, env))];
}

async function projectDirectoryIssues(config: ProjectConfig, source: string): Promise<ConfigIssue[]> {
  if (!(await isDirectory(config.project))) {
    return [issueAt(source, ["project"], `directory ${config.project} does not exist`)];
  }
  const root = await findRepositoryRoot(config.project);
  const project = await realpath(config.project);
  if (root === null) {
    return [issueAt(source, ["project"], `${config.project} is not inside a git repository`)];
  }
  if (root !== project) {
    return [issueAt(source, ["project"], `must be the root of the git repository (${root})`)];
  }
  return [];
}

async function harnessIssues(
  config: ProjectConfig,
  source: string,
  harnesses: HarnessRegistry,
  env: NodeJS.ProcessEnv,
): Promise<ConfigIssue[]> {
  const agents = [
    ["coder", config.coder],
    ["reviewer", config.reviewer],
  ] as const;
  const errors: ConfigIssue[] = [];
  for (const [name, agent] of agents) {
    if (agent === undefined) {
      continue;
    }
    errors.push(...(await oneHarnessIssue(source, name, agent.harness, harnesses, env)));
  }
  return errors;
}

async function oneHarnessIssue(
  source: string,
  name: string,
  harnessName: (typeof HARNESS_NAMES)[number],
  harnesses: HarnessRegistry,
  env: NodeJS.ProcessEnv,
): Promise<ConfigIssue[]> {
  const harness = harnesses.get(harnessName);
  const path = [name, "harness"];
  if (harness === undefined) {
    return [issueAt(source, path, `harness "${harnessName}" is not available`)];
  }
  if ((await findExecutable(harness.binary, env)) === null) {
    return [issueAt(source, path, `"${harness.binary}" (needed by harness ${harness.name}) was not found in PATH`)];
  }
  return [];
}

function zodIssues(source: string, error: z.ZodError): ConfigIssue[] {
  const issues: ConfigIssue[] = [];
  for (const issue of error.issues) {
    const path = issue.path.filter((segment): segment is string | number => typeof segment !== "symbol");
    if (issue.code === "unrecognized_keys") {
      for (const key of issue.keys) {
        issues.push(issueAt(source, [...path, key], `unknown key "${key}"`));
      }
      continue;
    }
    issues.push(issueAt(source, path, issue.message));
  }
  return issues;
}

function issueAt(source: string, path: readonly (string | number)[], message: string): ConfigIssue {
  const location = locate(source, path);
  return { path: formatPath(path), line: location.line, column: location.column, message };
}

function formatPath(path: readonly (string | number)[]): string {
  return path.reduce<string>((text, segment) => {
    if (typeof segment === "number") {
      return `${text}[${segment}]`;
    }
    return text === "" ? segment : `${text}.${segment}`;
  }, "");
}

function locate(source: string, path: readonly (string | number)[]): { line: number | null; column: number | null } {
  const key = [...path].reverse().find((segment) => typeof segment === "string");
  if (typeof key !== "string") {
    return { line: 1, column: 1 };
  }
  const index = source.indexOf(`"${key}"`);
  if (index === -1) {
    return { line: null, column: null };
  }
  const line = source.slice(0, index).split("\n").length;
  const column = index - source.lastIndexOf("\n", index);
  return { line, column };
}
