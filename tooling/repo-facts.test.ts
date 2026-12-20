import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "..");

interface PackageJson {
  engines?: { node?: string };
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

function readPackageJson(): PackageJson {
  const raw = fs.readFileSync(path.join(ROOT, "package.json"), "utf8");
  return JSON.parse(raw) as PackageJson;
}

describe("repo facts", () => {
  it(".nvmrc major version matches package.json engines.node", () => {
    const nvmrcPath = path.join(ROOT, ".nvmrc");
    expect(fs.existsSync(nvmrcPath)).toBe(true);
    const nvmrcMajor = fs.readFileSync(nvmrcPath, "utf8").trim().replace(/^v/, "").split(".")[0];
    expect(nvmrcMajor).toMatch(/^\d+$/);

    const pkg = readPackageJson();
    const nodeEngine = pkg.engines?.node;
    expect(nodeEngine).toBeDefined();
    const engineMajor = nodeEngine?.match(/(\d+)/)?.[1];
    expect(engineMajor).toBe(nvmrcMajor);
  });

  it(".github/workflows/ci.yml uses .nvmrc, --frozen-lockfile, and pnpm run check", () => {
    const ciPath = path.join(ROOT, ".github", "workflows", "ci.yml");
    expect(fs.existsSync(ciPath)).toBe(true);
    const ci = fs.readFileSync(ciPath, "utf8");
    expect(ci).toContain(".nvmrc");
    expect(ci).toContain("--frozen-lockfile");
    expect(ci).toContain("pnpm run check");
  });

  it("package.json scripts.check runs lint, typecheck, test, and build", () => {
    const pkg = readPackageJson();
    const check = pkg.scripts?.check;
    expect(check).toBeDefined();
    for (const step of ["lint", "typecheck", "test", "build"]) {
      expect(check).toContain(step);
      expect(pkg.scripts?.[step]).toBeDefined();
    }
  });

  it("vitest is in devDependencies, not dependencies", () => {
    const pkg = readPackageJson();
    expect(pkg.devDependencies?.vitest).toBeDefined();
    expect(pkg.dependencies?.vitest).toBeUndefined();
  });
});
