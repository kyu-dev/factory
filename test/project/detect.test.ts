import { describe, expect, it } from "vitest";
import { detectTooling } from "../../src/project/detect.ts";
import { parseFactory } from "../../src/factory/parse.ts";
import { renderInitialFactory } from "../../src/project/init.ts";
import { temporaryDirectory, writeFiles } from "../helpers.ts";

async function detect(files: Record<string, string>) {
  const root = temporaryDirectory();
  await writeFiles(root, files);
  return detectTooling(root);
}

describe("detectTooling", () => {
  it("installs with npm ci and gates on the package scripts", async () => {
    const scripts = { test: "vitest run", lint: "eslint .", build: "tsc", typecheck: "tsc --noEmit" };

    expect(await detect({ "package-lock.json": "{}", "package.json": JSON.stringify({ scripts }) })).toEqual({
      setup: ["npm ci"],
      gates: ["npm run typecheck", "npm run lint", "npm run test"],
    });
  });

  it("ignores the placeholder test script of npm init", async () => {
    const scripts = { test: 'echo "Error: no test specified" && exit 1' };

    expect(await detect({ "package-lock.json": "{}", "package.json": JSON.stringify({ scripts }) })).toEqual({
      setup: ["npm ci"],
      gates: [],
    });
  });

  it("detects pnpm and yarn berry", async () => {
    expect((await detect({ "pnpm-lock.yaml": "", "package.json": "{}" })).setup).toEqual(["pnpm install --frozen-lockfile"]);
    expect((await detect({ "yarn.lock": "", ".yarnrc.yml": "" })).setup).toEqual(["yarn install --immutable"]);
    expect((await detect({ "yarn.lock": "" })).setup).toEqual(["yarn install --frozen-lockfile"]);
  });

  it("detects other ecosystems", async () => {
    expect(await detect({ "uv.lock": "" })).toEqual({ setup: ["uv sync"], gates: [] });
    expect(await detect({ "go.mod": "" })).toEqual({ setup: ["go mod download"], gates: ["go vet ./...", "go test ./..."] });
    expect(await detect({ "Cargo.lock": "" })).toEqual({ setup: ["cargo fetch"], gates: ["cargo test"] });
  });

  it("combines ecosystems of a polyglot repository", async () => {
    expect((await detect({ "package-lock.json": "{}", "uv.lock": "" })).setup).toEqual(["npm ci", "uv sync"]);
  });

  it("detects nothing in an empty repository", async () => {
    expect(await detect({})).toEqual({ setup: [], gates: [] });
  });
});

describe("renderInitialFactory", () => {
  it("produces a valid factory", () => {
    const source = renderInitialFactory({ repository: "/repo", harness: "pi", setup: ["npm ci"], gates: ["npm run test"] });
    const parsed = parseFactory(source);

    expect(parsed.errors).toEqual([]);
    expect(parsed.warnings).toEqual([]);
    expect(parsed.factory?.flow.map((step) => step.id)).toEqual(["coder", "gate", "reviewer"]);
    expect(parsed.factory?.agents.get("reviewer")?.verdict).toBe(true);
  });

  it("warns when no gate could be detected", () => {
    const parsed = parseFactory(renderInitialFactory({ repository: "/repo", harness: "claude-code", setup: [], gates: [] }));

    expect(parsed.errors).toEqual([]);
    expect(parsed.warnings.map((warning) => warning.message)).toEqual([
      "has no gate: the factory commits only when a gate passes, so nothing will be committed",
    ]);
  });
});
