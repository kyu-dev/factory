import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SRC_DIR = path.resolve(import.meta.dirname, "..", "src");

type Layer = "infra" | "harness" | "project" | "steps" | "run" | "cli";

const ALLOWED_IMPORTS: Record<Layer, readonly Layer[]> = {
  infra: ["infra"],
  harness: ["harness", "infra"],
  project: ["project", "infra"],
  steps: ["steps", "harness", "project", "infra"],
  run: ["run", "steps", "harness", "project", "infra"],
  cli: ["cli", "run", "steps", "harness", "project", "infra"],
};

const KNOWN_LAYERS = new Set<string>(Object.keys(ALLOWED_IMPORTS));

function walkTsFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkTsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) {
      results.push(full);
    }
  }
  return results;
}

function layerOf(filePath: string): Layer | null {
  const rel = path.relative(SRC_DIR, filePath);
  if (rel.startsWith("..") || path.isAbsolute(rel)) return null;
  const segments = rel.split(path.sep);
  const first = segments[0];
  if (!first) return null;
  if (segments.length === 1) {
    if (first === "cli.ts") return "cli";
    if (first === "loop.ts") return "run";
    return null;
  }
  return KNOWN_LAYERS.has(first) ? (first as Layer) : null;
}

function extractSpecifiers(source: string): string[] {
  const specifiers: string[] = [];
  const patterns = [
    /(?:import|export)\s+(?:type\s+)?(?:[^"'\n]*?\s+from\s+)?["']([^"']+)["']/g,
    /import\(\s*["']([^"']+)["']\s*\)/g,
  ];
  for (const regex of patterns) {
    for (const match of source.matchAll(regex)) {
      const spec = match[1];
      if (spec) specifiers.push(spec);
    }
  }
  return specifiers;
}

function resolveTargetLayer(fromFile: string, specifier: string): Layer | null {
  if (!specifier.startsWith(".")) return null;
  const normalized = specifier.replace(/\.(?:js|mjs|cjs)$/, ".ts");
  const resolved = path.resolve(path.dirname(fromFile), normalized);
  const candidate =
    fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()
      ? path.join(resolved, "index.ts")
      : resolved.endsWith(".ts")
        ? resolved
        : `${resolved}.ts`;
  return layerOf(candidate);
}

describe("architecture layers", () => {
  it("enforces strict one-way imports across src/ layers", () => {
    const files = walkTsFiles(SRC_DIR);
    const violations: string[] = [];

    for (const file of files) {
      const fromLayer = layerOf(file);
      if (!fromLayer) continue;
      const allowed = ALLOWED_IMPORTS[fromLayer];
      const source = fs.readFileSync(file, "utf8");
      for (const spec of extractSpecifiers(source)) {
        const targetLayer = resolveTargetLayer(file, spec);
        if (!targetLayer) continue;
        if (!allowed.includes(targetLayer)) {
          const rel = path.relative(SRC_DIR, file);
          violations.push(
            `${rel} (${fromLayer}) must not import "${spec}" (${targetLayer}); allowed: [${allowed.join(", ")}]`,
          );
        }
      }
    }

    expect(violations).toEqual([]);
  });
});
