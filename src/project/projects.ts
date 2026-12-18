import { realpath } from "node:fs/promises";
import { parseDocument } from "yaml";
import { FactoryError } from "../errors.ts";
import { listDirectoryNames, pathExists, readTextIfExists } from "../infra/fs.ts";
import { findRepositoryRoot } from "../infra/git.ts";
import { projectPaths, projectsDirectory, type ProjectPaths } from "./paths.ts";

export interface ProjectEntry {
  paths: ProjectPaths;
  repository: string | null;
  problem: string | null;
}

export async function listProjects(home: string): Promise<ProjectEntry[]> {
  const entries: ProjectEntry[] = [];
  for (const id of await listDirectoryNames(projectsDirectory(home))) {
    const paths = projectPaths(home, id);
    const source = await readTextIfExists(paths.factory);
    if (source === null) {
      continue;
    }
    entries.push({ paths, ...readRepository(source) });
  }
  return entries;
}

function readRepository(source: string): { repository: string | null; problem: string | null } {
  const document = parseDocument(source);
  if (document.errors.length > 0) {
    return { repository: null, problem: `invalid YAML: ${document.errors[0]?.message ?? "unknown error"}` };
  }
  const project: unknown = document.get("project");
  if (typeof project !== "string" || project === "") {
    return { repository: null, problem: "missing `project`" };
  }
  return { repository: project, problem: null };
}

export async function readProjectRepository(paths: ProjectPaths): Promise<string> {
  const source = await readTextIfExists(paths.factory);
  if (source === null) {
    throw new FactoryError("PROJECT_NOT_FOUND", `No factory file at ${paths.factory}`);
  }
  const { repository, problem } = readRepository(source);
  if (repository === null) {
    throw new FactoryError("INVALID_CONFIG", `${paths.factory} is invalid: ${problem}`);
  }
  return repository;
}

export async function findProjectsForRepository(home: string, repository: string): Promise<ProjectEntry[]> {
  const matches: ProjectEntry[] = [];
  for (const entry of await listProjects(home)) {
    if (entry.repository !== null && (await canonical(entry.repository)) === repository) {
      matches.push(entry);
    }
  }
  return matches;
}

export async function resolveProject(home: string, selection: { projectId: string | undefined; cwd: string }): Promise<ProjectPaths> {
  if (selection.projectId !== undefined) {
    const paths = projectPaths(home, selection.projectId);
    if (!(await pathExists(paths.factory))) {
      throw new FactoryError("PROJECT_NOT_FOUND", `No project "${selection.projectId}" (expected ${paths.factory})`);
    }
    return paths;
  }

  const repository = await findRepositoryRoot(selection.cwd);
  if (repository === null) {
    throw new FactoryError(
      "NOT_A_GIT_REPOSITORY",
      `${selection.cwd} is not inside a git repository: run this command from a repository or pass --project <id>`,
    );
  }
  const matches = await findProjectsForRepository(home, repository);
  if (matches.length === 1) {
    return matches[0]!.paths;
  }
  if (matches.length > 1) {
    const ids = matches.map((match) => match.paths.id).join(", ");
    throw new FactoryError("AMBIGUOUS_PROJECT", `Several projects use ${repository}: ${ids}. Pass --project <id>.`);
  }
  const unreadable = (await listProjects(home)).filter((entry) => entry.problem !== null);
  const hint =
    unreadable.length === 0
      ? ""
      : ` Some factories could not be read: ${unreadable.map((entry) => `${entry.paths.factory} (${entry.problem})`).join(", ")}.`;
  throw new FactoryError("PROJECT_NOT_FOUND", `No project for ${repository}: run \`factory init\` first.${hint}`);
}

async function canonical(path: string): Promise<string | null> {
  try {
    return await realpath(path);
  } catch {
    return null;
  }
}
