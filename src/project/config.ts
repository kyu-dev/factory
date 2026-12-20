import path from "node:path";
import { z } from "zod";
import { readJsonFile } from "../infra/fs.js";
import type { ProjectPaths } from "./paths.js";

export const DEFAULT_MAX_ITERATIONS = 3;

const llmStepSchema = z.strictObject({
  harness: z.enum(["claude-code", "pi"]),
  model: z.string().min(1).optional(),
});

export const factoryConfigSchema = z.strictObject({
  project: z.string().refine((value) => path.isAbsolute(value), "must be an absolute path"),
  gates: z.array(z.string().min(1)),
  coder: llmStepSchema,
  reviewer: llmStepSchema,
  maxIterations: z.int().positive().default(DEFAULT_MAX_ITERATIONS),
});

export type FactoryConfig = z.output<typeof factoryConfigSchema>;
export type HarnessName = FactoryConfig["coder"]["harness"];

export function loadFactoryConfig(project: ProjectPaths): Promise<FactoryConfig> {
  return readJsonFile(project.config, factoryConfigSchema);
}
