import { mkdir, writeFile } from "node:fs/promises";
import { basename } from "node:path";
import { Document } from "yaml";
import { FactoryError, isNodeError } from "../errors.ts";
import { RETRY } from "../factory/factory.ts";
import type { ConfigIssue } from "../factory/issues.ts";
import { parseFactory } from "../factory/parse.ts";
import type { HarnessName } from "../harness/harness.ts";
import { findRepositoryRoot } from "../infra/git.ts";
import { detectTooling } from "./detect.ts";
import { projectPaths, type ProjectPaths } from "./paths.ts";
import { findProjectsForRepository } from "./projects.ts";

const PROJECT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

const CODER_PROMPT = [
  "Implement this task in the repository: {{task}}",
  "Follow the conventions of the codebase and add or update tests for the behavior you change.",
].join("\n");

const REVIEWER_PROMPT = [
  "Review the changes made for this task: {{task}}",
  "Check that they are correct, complete, safe, tested and consistent with the codebase.",
].join("\n");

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
  gates: string[];
  warnings: ConfigIssue[];
}

export async function initProject(options: InitOptions): Promise<InitResult> {
  const repository = await findRepositoryRoot(options.cwd);
  if (repository === null) {
    throw new FactoryError("NOT_A_GIT_REPOSITORY", `${options.cwd} is not inside a git repository`);
  }

  const existing = await findProjectsForRepository(options.home, repository);
  if (existing.length > 0) {
    const ids = existing.map((entry) => `${entry.paths.id} (${entry.paths.factory})`).join(", ");
    throw new FactoryError("PROJECT_EXISTS", `${repository} is already initialized as ${ids}`);
  }

  const id = options.id ?? defaultProjectId(repository);
  if (!PROJECT_ID_PATTERN.test(id)) {
    throw new FactoryError("USAGE", `Invalid project id "${id}": use letters, digits, ".", "-" and "_"`);
  }

  const tooling = await detectTooling(repository);
  const source = renderInitialFactory({ repository, harness: options.harness, ...tooling });
  const parsed = parseFactory(source);
  if (parsed.factory === null) {
    throw new FactoryError("INTERNAL", "The generated factory.yaml is invalid", { errors: parsed.errors });
  }

  const project = projectPaths(options.home, id);
  await mkdir(project.root, { recursive: true });
  try {
    await writeFile(project.factory, source, { encoding: "utf8", flag: "wx" });
  } catch (error) {
    if (isNodeError(error, "EEXIST")) {
      throw new FactoryError("PROJECT_EXISTS", `Project "${id}" already exists (${project.factory}); choose another id with --id`);
    }
    throw error;
  }
  await Promise.all([project.worktrees, project.runs, project.memory].map((path) => mkdir(path, { recursive: true })));

  return { project, repository, setup: tooling.setup, gates: tooling.gates, warnings: parsed.warnings };
}

function defaultProjectId(repository: string): string {
  return basename(repository).replace(/[^A-Za-z0-9._-]/g, "-").replace(/^[^A-Za-z0-9]+/, "");
}

export function renderInitialFactory(input: {
  repository: string;
  harness: HarnessName;
  setup: readonly string[];
  gates: readonly string[];
}): string {
  const flow: Record<string, unknown>[] = [{ agent: "coder", on_fail: RETRY, max: 2 }];
  if (input.gates.length > 0) {
    flow.push({ gate: [...input.gates], on_fail: "coder", max: 3 });
  }
  flow.push({ agent: "reviewer", on_fail: "coder", max: 2 });

  const document = new Document({
    project: input.repository,
    setup: [...input.setup],
    agents: {
      coder: { harness: input.harness, prompt: CODER_PROMPT },
      reviewer: { harness: input.harness, prompt: REVIEWER_PROMPT, verdict: true },
    },
    flow,
  });
  document.commentBefore = " Check it with `factory validate` after editing.";
  return document.toString({ lineWidth: 0 });
}
