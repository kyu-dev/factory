import { join } from "node:path";
import { z } from "zod";
import { pathExists, readTextIfExists } from "../infra/fs.ts";

export interface Tooling {
  setup: string[];
  gates: string[];
}

interface JavaScriptPackageManager {
  name: string;
  lockfiles: readonly string[];
  install: (repository: string) => Promise<string>;
}

const JAVASCRIPT_PACKAGE_MANAGERS: readonly JavaScriptPackageManager[] = [
  { name: "pnpm", lockfiles: ["pnpm-lock.yaml"], install: async () => "pnpm install --frozen-lockfile" },
  {
    name: "yarn",
    lockfiles: ["yarn.lock"],
    install: async (repository) =>
      (await pathExists(join(repository, ".yarnrc.yml"))) ? "yarn install --immutable" : "yarn install --frozen-lockfile",
  },
  { name: "bun", lockfiles: ["bun.lock", "bun.lockb"], install: async () => "bun install --frozen-lockfile" },
  { name: "npm", lockfiles: ["package-lock.json"], install: async () => "npm ci" },
];

const OTHER_ECOSYSTEMS: readonly { marker: string; setup: string; gates: readonly string[] }[] = [
  { marker: "uv.lock", setup: "uv sync", gates: [] },
  { marker: "poetry.lock", setup: "poetry install", gates: [] },
  { marker: "go.mod", setup: "go mod download", gates: ["go vet ./...", "go test ./..."] },
  { marker: "Cargo.lock", setup: "cargo fetch", gates: ["cargo test"] },
  { marker: "Gemfile.lock", setup: "bundle install", gates: [] },
  { marker: "composer.lock", setup: "composer install", gates: [] },
];

const GATE_SCRIPTS = ["typecheck", "lint", "test"] as const;
const NPM_PLACEHOLDER_TEST = /no test specified/;

const packageJsonSchema = z.object({
  scripts: z.record(z.string(), z.string()).optional(),
});

export async function detectTooling(repository: string): Promise<Tooling> {
  const setup: string[] = [];
  const gates: string[] = [];

  const packageManager = await findJavaScriptPackageManager(repository);
  if (packageManager !== null) {
    setup.push(await packageManager.install(repository));
    gates.push(...(await javascriptGates(repository, packageManager.name)));
  }

  for (const ecosystem of OTHER_ECOSYSTEMS) {
    if (await pathExists(join(repository, ecosystem.marker))) {
      setup.push(ecosystem.setup);
      gates.push(...ecosystem.gates);
    }
  }
  return { setup, gates };
}

async function findJavaScriptPackageManager(repository: string): Promise<JavaScriptPackageManager | null> {
  for (const manager of JAVASCRIPT_PACKAGE_MANAGERS) {
    for (const lockfile of manager.lockfiles) {
      if (await pathExists(join(repository, lockfile))) {
        return manager;
      }
    }
  }
  return null;
}

async function javascriptGates(repository: string, packageManager: string): Promise<string[]> {
  const source = await readTextIfExists(join(repository, "package.json"));
  if (source === null) {
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch {
    return [];
  }
  const scripts = packageJsonSchema.safeParse(parsed).data?.scripts ?? {};
  return GATE_SCRIPTS.filter((name) => {
    const script = scripts[name];
    return script !== undefined && !(name === "test" && NPM_PLACEHOLDER_TEST.test(script));
  }).map((name) => `${packageManager} run ${name}`);
}
