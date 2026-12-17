import type { HarnessName } from "../../harness/harness.ts";
import { installSkills } from "../../skills/install.ts";
import type { CommandContext } from "../context.ts";
import { ExitCode, type ExitCodeValue } from "../exit-codes.ts";

export interface SkillsInstallOptions {
  harness: HarnessName;
}

export async function skillsInstallCommand(context: CommandContext, options: SkillsInstallOptions): Promise<ExitCodeValue> {
  const installation = await installSkills(options.harness, context.env);
  context.output.result(installation, (data) =>
    [`installed ${data.skills.length} skill(s) for ${data.harness} in ${data.directory}`, ...data.skills.map((skill) => `  ${skill}`)].join(
      "\n",
    ),
  );
  return ExitCode.success;
}
