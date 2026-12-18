import { readdir, readFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SOURCE_EXTENSION = ".ts";
const RELATIVE_IMPORT_PATTERN = /from\s+["'](\.[^"']+)["']/g;
const CHILD_PROCESS_IMPORT_PATTERN = /(?:\bfrom\s+|\bimport\s*\(?\s*)["']node:child_process["']/;
const LAYERS = ["cli", "run", "project", "factory", "harness", "infra", "errors"] as const;
const SRC_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "src");

type Layer = (typeof LAYERS)[number];

describe("architecture", () => {
  it("imports only from the same layer or a later one", async () => {
    const violations = await layerViolations();
    expect(violations, violations.join("\n")).toEqual([]);
  });

  it("imports node:child_process only from infra", async () => {
    const violations = await childProcessViolations();
    expect(violations, violations.join("\n")).toEqual([]);
  });
});

async function layerViolations(): Promise<string[]> {
  const violations: string[] = [];
  for (const file of await listTypeScriptFiles(SRC_ROOT)) {
    violations.push(...(await importViolations(file)));
  }
  return violations;
}

async function importViolations(file: string): Promise<string[]> {
  const source = await readFile(file, "utf8");
  const importer = layerOf(file);
  const violations: string[] = [];
  for (const specifier of relativeImports(source)) {
    const imported = layerOf(resolve(dirname(file), specifier));
    if (layerIndex(importer) > layerIndex(imported)) {
      violations.push(layerViolation(file, specifier, importer, imported));
    }
  }
  return violations;
}

async function childProcessViolations(): Promise<string[]> {
  const violations: string[] = [];
  for (const file of await listTypeScriptFiles(SRC_ROOT)) {
    if (layerOf(file) === "infra") {
      continue;
    }
    const source = await readFile(file, "utf8");
    if (CHILD_PROCESS_IMPORT_PATTERN.test(source)) {
      violations.push(`${displayPath(file)} imports node:child_process`);
    }
  }
  return violations;
}

async function listTypeScriptFiles(directory: string): Promise<string[]> {
  const files: string[] = [];
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listTypeScriptFiles(path)));
    } else if (entry.name.endsWith(SOURCE_EXTENSION)) {
      files.push(path);
    }
  }
  return files;
}

function relativeImports(source: string): string[] {
  return [...source.matchAll(RELATIVE_IMPORT_PATTERN)].flatMap((match) => {
    const specifier = match[1];
    return specifier === undefined ? [] : [specifier];
  });
}

function layerOf(file: string): Layer {
  const top = relative(SRC_ROOT, file).split(sep)[0];
  if (top === "errors.ts") {
    return "errors";
  }
  if (top === "cli.ts") {
    return "cli";
  }
  if (top !== undefined && isLayer(top)) {
    return top;
  }
  throw new Error(`no layer for ${displayPath(file)}`);
}

function isLayer(value: string): value is Layer {
  return (LAYERS as readonly string[]).includes(value);
}

function layerIndex(layer: Layer): number {
  return LAYERS.indexOf(layer);
}

function layerViolation(file: string, specifier: string, importer: Layer, imported: Layer): string {
  return `${displayPath(file)} imports ${specifier} (${importer} cannot import ${imported})`;
}

function displayPath(file: string): string {
  return relative(join(SRC_ROOT, ".."), file);
}
