import path from "node:path";
import { z } from "zod";
import { readJsonFile, writeJsonAtomic } from "../infra/fs.js";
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

const configChangeSchema = factoryConfigSchema.omit({ project: true }).partial();

export type FactoryConfig = z.output<typeof factoryConfigSchema>;
export type HarnessName = FactoryConfig["coder"]["harness"];

export function loadFactoryConfig(project: ProjectPaths): Promise<FactoryConfig> {
  return readJsonFile(project.config, factoryConfigSchema);
}

export async function updateFactoryConfig(
  project: ProjectPaths,
  change: unknown,
): Promise<FactoryConfig> {
  const parsedChange = configChangeSchema.safeParse(change);
  if (!parsedChange.success) {
    throw new Error(`Invalid config change:\n${z.prettifyError(parsedChange.error)}`);
  }
  const config = factoryConfigSchema.parse({
    ...(await loadFactoryConfig(project)),
    ...parsedChange.data,
  });
  await writeJsonAtomic(project.config, config);
  return config;
}
