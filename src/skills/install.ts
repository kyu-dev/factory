import { cp, mkdir, readdir, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { HarnessName } from "../harness/harness.ts";

const SKILLS_SOURCE = fileURLToPath(new URL("../../skills", import.meta.url));
const SKILL_PREFIX = "factory-";

export interface SkillInstallation {
  harness: HarnessName;
  directory: string;
  skills: string[];
}

export function skillsDirectory(harness: HarnessName, env: NodeJS.ProcessEnv): string {
  switch (harness) {
    case "claude-code":
      return join(nonEmpty(env["CLAUDE_CONFIG_DIR"]) ?? join(homedir(), ".claude"), "skills");
    case "pi":
      return join(nonEmpty(env["PI_CODING_AGENT_DIR"]) ?? join(homedir(), ".pi", "agent"), "skills");
  }
}

export async function installSkills(harness: HarnessName, env: NodeJS.ProcessEnv): Promise<SkillInstallation> {
  const directory = skillsDirectory(harness, env);
  const entries = await readdir(SKILLS_SOURCE, { withFileTypes: true });
  const skills = entries
    .filter((entry) => entry.isDirectory() && entry.name.startsWith(SKILL_PREFIX))
    .map((entry) => entry.name)
    .toSorted();

  await mkdir(directory, { recursive: true });
  for (const skill of skills) {
    const destination = join(directory, skill);
    await rm(destination, { recursive: true, force: true });
    await cp(join(SKILLS_SOURCE, skill), destination, { recursive: true });
  }
  return { harness, directory, skills };
}

function nonEmpty(value: string | undefined): string | undefined {
  return value === undefined || value === "" ? undefined : value;
}
