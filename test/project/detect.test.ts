import { describe, expect, it } from "vitest";
import { configWarnings, parseProjectConfig } from "../../src/project/config.ts";
import { detectTooling } from "../../src/project/detect.ts";
import { renderInitialProject } from "../../src/project/init.ts";
import { buildPipeline } from "../../src/run/pipeline.ts";
import { temporaryDirectory, writeFiles } from "../helpers.ts";

async function detect(files: Record<string, string>) {
  const root = temporaryDirectory();
  await writeFiles(root, files);
  return detectTooling(root);
}

describe("detectTooling", () => {
  it("installs with npm ci and checks the package scripts", async () => {
    const scripts = { test: "vitest run", lint: "eslint .", build: "tsc", typecheck: "tsc --noEmit" };

    expect(await detect({ "package-lock.json": "{}", "package.json": JSON.stringify({ scripts }) })).toEqual({
      setup: ["npm ci"],
      checks: ["npm run typecheck", "npm run lint", "npm run test"],
    });
  });

  it("ignores the placeholder test script of npm init", async () => {
    const scripts = { test: 'echo "Error: no test specified" && exit 1' };

    expect(await detect({ "package-lock.json": "{}", "package.json": JSON.stringify({ scripts }) })).toEqual({
      setup: ["npm ci"],
      checks: [],
    });
  });

  it("detects pnpm and yarn berry", async () => {
    expect((await detect({ "pnpm-lock.yaml": "", "package.json": "{}" })).setup).toEqual(["pnpm install --frozen-lockfile"]);
    expect((await detect({ "yarn.lock": "", ".yarnrc.yml": "" })).setup).toEqual(["yarn install --immutable"]);
    expect((await detect({ "yarn.lock": "" })).setup).toEqual(["yarn install --frozen-lockfile"]);
  });

  it("detects other ecosystems", async () => {
    expect(await detect({ "uv.lock": "" })).toEqual({ setup: ["uv sync"], checks: [] });
    expect(await detect({ "go.mod": "" })).toEqual({ setup: ["go mod download"], checks: ["go vet ./...", "go test ./..."] });
    expect(await detect({ "Cargo.lock": "" })).toEqual({ setup: ["cargo fetch"], checks: ["cargo test"] });
  });

  it("combines ecosystems of a polyglot repository", async () => {
    expect((await detect({ "package-lock.json": "{}", "uv.lock": "" })).setup).toEqual(["npm ci", "uv sync"]);
  });

  it("detects nothing in an empty repository", async () => {
    expect(await detect({})).toEqual({ setup: [], checks: [] });
  });
});

describe("renderInitialProject", () => {
  it("produces a valid project.json with the fixed pipeline", () => {
    const source = renderInitialProject({ repository: "/repo", harness: "pi", setup: ["npm ci"], checks: ["npm run test"] });
    const parsed = parseProjectConfig(source);

    expect(parsed.errors).toEqual([]);
    expect(parsed.config?.coder.harness).toBe("pi");
    expect(parsed.config?.coder.instructions).toBeUndefined();
    expect(parsed.config?.reviewer?.harness).toBe("pi");
    expect(parsed.config?.reviewer?.instructions).toBeUndefined();
    expect(source).not.toContain("instructions");
    expect(buildPipeline(parsed.config!).steps.map((step) => step.id)).toEqual(["coder", "checks", "reviewer"]);
  });

  it("warns when no check could be detected", () => {
    const source = renderInitialProject({ repository: "/repo", harness: "claude-code", setup: [], checks: [] });
    const parsed = parseProjectConfig(source);

    expect(parsed.errors).toEqual([]);
    expect(configWarnings(parsed.config!, source).map((warning) => warning.message)).toEqual([
      "is empty: the run commits the coder's work without running a check",
    ]);
  });
});
