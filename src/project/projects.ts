import { mkdir, realpath } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { listDirectories, pathExists, readJsonFile, writeJsonAtomic } from "../infra/fs.js";
import { repositoryRoot } from "../infra/git.js";
import { DEFAULT_MAX_ITERATIONS, type FactoryConfig } from "./config.js";
import { type ProjectPaths, projectPaths } from "./paths.js";

const projectPathSchema = z.object({ project: z.string() });

export interface ProjectSelection {
  projectId: string | undefined;
  cwd: string;
}

export async function listProjects(factoryHome: string): Promise<ProjectPaths[]> {
  const ids = await listDirectories(path.join(factoryHome, "projects"));
  const projects = ids.map((id) => projectPaths(factoryHome, id));
  const withConfig = await Promise.all(projects.map((project) => pathExists(project.config)));
  return projects.filter((_, index) => withConfig[index]);
}

export async function resolveProject(
  factoryHome: string,
  { projectId, cwd }: ProjectSelection,
): Promise<ProjectPaths> {
  if (projectId !== undefined) {
    const project = projectPaths(factoryHome, projectId);
    if (!(await pathExists(project.config))) {
      throw new Error(`No project "${projectId}": ${project.config} does not exist`);
    }
    return project;
  }
  const repo = await canonicalRepositoryRoot(cwd);
  const matches: ProjectPaths[] = [];
  for (const project of await listProjects(factoryHome)) {
    if ((await projectRepository(project)) === repo) matches.push(project);
  }
  const [match, ...others] = matches;
  if (match === undefined) throw new Error(`No project for ${repo}: run \`factory init\` first`);
  if (others.length > 0) {
    const ids = matches.map((project) => project.id).join(", ");
    throw new Error(`Several projects use ${repo} (${ids}): pass --project <id>`);
  }
  return match;
}

export async function findRunProject(factoryHome: string, runId: string): Promise<ProjectPaths> {
  for (const project of await listProjects(factoryHome)) {
    if (await pathExists(path.join(project.runs, runId, "state.json"))) return project;
  }
  throw new Error(`No run with id ${runId}`);
}

export async function initProject(
  factoryHome: string,
  { projectId, cwd }: ProjectSelection,
): Promise<ProjectPaths> {
  const repo = await canonicalRepositoryRoot(cwd);
  const project = projectPaths(factoryHome, projectId ?? path.basename(repo));
  if (await pathExists(project.config)) {
    throw new Error(`Project "${project.id}" already exists: ${project.config}`);
  }
  await mkdir(project.memory, { recursive: true });
  const config: FactoryConfig = {
    project: repo,
    gates: [],
    coder: { harness: "pi" },
    reviewer: { harness: "claude-code" },
    maxIterations: DEFAULT_MAX_ITERATIONS,
  };
  await writeJsonAtomic(project.config, config);
  return project;
}

async function canonicalRepositoryRoot(cwd: string): Promise<string> {
  const root = await repositoryRoot(cwd);
  if (root === null) throw new Error(`${cwd} is not inside a git repository`);
  return realpath(root);
}

async function projectRepository(project: ProjectPaths): Promise<string | null> {
  try {
    const { project: repo } = await readJsonFile(project.config, projectPathSchema);
    return await realpath(repo);
  } catch {
    return null;
  }
}
