import { mkdir, writeFile } from "node:fs/promises";
import { basename } from "node:path";
import { FactoryError, isNodeError } from "../errors.ts";
import type { HarnessName } from "../harness/harness.ts";
import { findRepositoryRoot } from "../infra/git.ts";
import { configWarnings, DEFAULT_MAX_ITERATIONS, parseProjectConfig, type ConfigIssue } from "./config.ts";
import { detectTooling } from "./detect.ts";
import { projectPaths, type ProjectPaths } from "./paths.ts";
import { findProjectsForRepository } from "./projects.ts";

const PROJECT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export interface InitOptions {
  home: string;
  cwd: string;
  id: string | undefined;
  harness: HarnessName;
}

export interface InitResult {
  project: ProjectPaths;
  repository: string;
  setup: string[];
  checks: string[];
  warnings: ConfigIssue[];
}

export async function initProject(options: InitOptions): Promise<InitResult> {
  const repository = await findRepositoryRoot(options.cwd);
  if (repository === null) {
    throw new FactoryError("NOT_A_GIT_REPOSITORY", `${options.cwd} is not inside a git repository`);
  }

  const existing = await findProjectsForRepository(options.home, repository);
  if (existing.length > 0) {
    const ids = existing.map((entry) => `${entry.paths.id} (${entry.paths.config})`).join(", ");
    throw new FactoryError("PROJECT_EXISTS", `${repository} is already initialized as ${ids}`);
  }

  const id = options.id ?? defaultProjectId(repository);
  if (!PROJECT_ID_PATTERN.test(id)) {
    throw new FactoryError("USAGE", `Invalid project id "${id}": use letters, digits, ".", "-" and "_"`);
  }

  const tooling = await detectTooling(repository);
  const source = renderInitialProject({ repository, harness: options.harness, ...tooling });
  const project = projectPaths(options.home, id);
  await mkdir(project.root, { recursive: true });
  try {
    await writeFile(project.config, source, { encoding: "utf8", flag: "wx" });
  } catch (error) {
    if (isNodeError(error, "EEXIST")) {
      throw new FactoryError("PROJECT_EXISTS", `Project "${id}" already exists (${project.config}); choose another id with --id`);
    }
    throw error;
  }
  await Promise.all([project.worktrees, project.runs, project.memory].map((path) => mkdir(path, { recursive: true })));

  const parsed = parseProjectConfig(source);
  if (parsed.config === null) {
    throw new FactoryError("INTERNAL", "The generated project.json is invalid", { errors: parsed.errors });
  }
  return { project, repository, setup: tooling.setup, checks: tooling.checks, warnings: configWarnings(parsed.config, source) };
}

function defaultProjectId(repository: string): string {
  return basename(repository).replace(/[^A-Za-z0-9._-]/g, "-").replace(/^[^A-Za-z0-9]+/, "");
}

export function renderInitialProject(input: {
  repository: string;
  harness: HarnessName;
  setup: readonly string[];
  checks: readonly string[];
}): string {
  return `${JSON.stringify(
    {
      project: input.repository,
      setup: [...input.setup],
      checks: [...input.checks],
      coder: { harness: input.harness },
      reviewer: { harness: input.harness },
      maxIterations: DEFAULT_MAX_ITERATIONS,
    },
    null,
    2,
  )}\n`;
}

