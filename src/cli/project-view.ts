import { type FactoryConfig, loadFactoryConfig } from "../project/config.js";
import type { ProjectPaths } from "../project/paths.js";

export interface ProjectView {
  project: string;
  file: string;
  config: FactoryConfig | null;
  error: string | null;
}

export async function describeProject(project: ProjectPaths): Promise<ProjectView> {
  try {
    const config = await loadFactoryConfig(project);
    return { project: project.id, file: project.config, config, error: null };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { project: project.id, file: project.config, config: null, error: message };
  }
}
