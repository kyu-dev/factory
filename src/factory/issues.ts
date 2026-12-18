import { isMap, isScalar, type Document, type LineCounter, type YAMLError } from "yaml";
import type { z } from "zod";

export interface ConfigIssue {
  path: string;
  line: number | null;
  column: number | null;
  message: string;
}

export type IssuePath = readonly (string | number)[];

export interface PendingIssue {
  path: IssuePath;
  key: string | null;
  message: string;
}

export function formatIssue(issue: ConfigIssue): string {
  const location = issue.line === null ? "" : `line ${issue.line}:${issue.column} `;
  const path = issue.path === "" ? "" : `${issue.path}: `;
  return `${location}${path}${issue.message}`;
}

export class IssueCollector {
  readonly errors: PendingIssue[] = [];
  readonly warnings: PendingIssue[] = [];

  error(path: IssuePath, message: string, key: string | null = null): void {
    this.errors.push({ path, key, message });
  }

  warning(path: IssuePath, message: string, key: string | null = null): void {
    this.warnings.push({ path, key, message });
  }

  zodErrors(basePath: IssuePath, error: z.ZodError): void {
    for (const issue of error.issues) {
      const relative = issue.path.filter((segment) => typeof segment !== "symbol");
      this.error([...basePath, ...relative], issue.message);
    }
  }

  unknownKeys(value: Record<string, unknown>, allowed: readonly string[], path: IssuePath): void {
    for (const key of Object.keys(value)) {
      if (!allowed.includes(key)) {
        this.error(path, unknownKeyMessage(key, allowed), key);
      }
    }
  }
}

export function sortByPosition(issues: ConfigIssue[]): ConfigIssue[] {
  const rank = (issue: ConfigIssue) => [issue.line ?? Number.MAX_SAFE_INTEGER, issue.column ?? 0] as const;
  return issues.toSorted((left, right) => {
    const [leftLine, leftColumn] = rank(left);
    const [rightLine, rightColumn] = rank(right);
    return leftLine - rightLine || leftColumn - rightColumn;
  });
}

export function unknownAgentMessage(name: string, declared: ReadonlySet<string>): string {
  const names = [...declared];
  if (names.length === 0) {
    return `unknown agent "${name}": no agents are defined`;
  }
  const suggestion = closestMatch(name, names);
  const hint = suggestion === null ? "" : ` (did you mean "${suggestion}"?)`;
  return `unknown agent "${name}"${hint}; defined agents: ${names.join(", ")}`;
}

function unknownKeyMessage(key: string, allowed: readonly string[]): string {
  const suggestion = closestMatch(key, allowed);
  const hint = suggestion === null ? "" : ` (did you mean "${suggestion}"?)`;
  return `unknown key "${key}"${hint}; allowed keys: ${allowed.join(", ")}`;
}

function closestMatch(input: string, candidates: readonly string[]): string | null {
  let best: string | null = null;
  let bestDistance = Math.max(2, Math.floor(input.length / 3)) + 1;
  for (const candidate of candidates) {
    const distance = editDistance(input.toLowerCase(), candidate.toLowerCase());
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return best;
}

function editDistance(left: string, right: string): number {
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= right.length; j += 1) {
      const substitution = previous[j - 1]! + (left[i - 1] === right[j - 1] ? 0 : 1);
      current.push(Math.min(previous[j]! + 1, current[j - 1]! + 1, substitution));
    }
    previous = current;
  }
  return previous[right.length]!;
}

export function yamlErrorToIssue(error: YAMLError, lineCounter: LineCounter): ConfigIssue {
  const position = lineCounter.linePos(error.pos[0]);
  return { path: "", line: position.line, column: position.col, message: error.message };
}

export function locateIssue(issue: PendingIssue, document: Document, lineCounter: LineCounter): ConfigIssue {
  const offset = findOffset(issue, document);
  const position = offset === null ? null : lineCounter.linePos(offset);
  const path = issue.key === null ? issue.path : [...issue.path, issue.key];
  return {
    path: formatPath(path),
    line: position?.line ?? null,
    column: position?.col ?? null,
    message: issue.message,
  };
}

function findOffset(issue: PendingIssue, document: Document): number | null {
  const node = issue.path.length === 0 ? document.contents : document.getIn(issue.path, true);
  if (issue.key !== null && isMap(node)) {
    const pair = node.items.find((item) => isScalar(item.key) && item.key.value === issue.key);
    if (pair !== undefined && isScalar(pair.key) && pair.key.range) {
      return pair.key.range[0];
    }
  }
  if (node !== null && typeof node === "object" && "range" in node && Array.isArray(node.range)) {
    return node.range[0] as number;
  }
  if (issue.path.length > 0) {
    return findOffset({ path: issue.path.slice(0, -1), key: null, message: issue.message }, document);
  }
  return null;
}

function formatPath(path: IssuePath): string {
  return path.reduce<string>((formatted, segment) => {
    if (typeof segment === "number") {
      return `${formatted}[${segment}]`;
    }
    return formatted === "" ? segment : `${formatted}.${segment}`;
  }, "");
}
