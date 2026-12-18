import { validateFactoryFile } from "../../factory/load.ts";
import type { ConfigIssue } from "../../factory/issues.ts";
import type { HarnessName } from "../../harness/harness.ts";
import { initProject } from "../../project/init.ts";
import { resolveProject } from "../../project/projects.ts";
import type { CommandContext } from "../context.ts";
import { ExitCode, type ExitCodeValue } from "../exit-codes.ts";
import { renderIssues } from "../render.ts";

export interface InitCommandOptions {
  id?: string;
  harness: HarnessName;
}

export async function initCommand(context: CommandContext, options: InitCommandOptions): Promise<ExitCodeValue> {
  const result = await initProject({ home: context.home, cwd: context.cwd, id: options.id, harness: options.harness });
  const report = {
    project: result.project.id,
    repository: result.repository,
    directory: result.project.root,
    factory: result.project.factory,
    memory: result.project.memory,
    setup: result.setup,
    gates: result.gates,
    warnings: result.warnings,
  };
  context.output.result(report, (data) =>
    [
      `initialized project ${data.project} for ${data.repository}`,
      `  factory  ${data.factory}`,
      `  setup    ${data.setup.length === 0 ? "(none detected)" : data.setup.join(" && ")}`,
      `  gates    ${data.gates.length === 0 ? "(none detected)" : data.gates.join(", ")}`,
      ...renderIssues("warning", data.warnings),
      "review factory.yaml, then check it with `factory validate`",
    ].join("\n"),
  );
  return ExitCode.success;
}

export interface ProjectSelectionOptions {
  project?: string;
}

interface ValidationReport {
  project: string;
  factory: string;
  valid: boolean;
  errors: ConfigIssue[];
  warnings: ConfigIssue[];
}

export async function validateCommand(context: CommandContext, options: ProjectSelectionOptions): Promise<ExitCodeValue> {
  const project = await resolveProject(context.home, { projectId: options.project, cwd: context.cwd });
  const validation = await validateFactoryFile(project.factory, context.harnesses, context.env);
  const report: ValidationReport = {
    project: project.id,
    factory: project.factory,
    valid: validation.errors.length === 0,
    errors: validation.errors,
    warnings: validation.warnings,
  };
  context.output.result(report, (data) =>
    [
      `${data.factory}: ${data.valid ? "valid" : "invalid"}`,
      ...renderIssues("error", data.errors),
      ...renderIssues("warning", data.warnings),
    ].join("\n"),
  );
  return report.valid ? ExitCode.success : ExitCode.invalidConfig;
}
