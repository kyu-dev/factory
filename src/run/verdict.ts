import { z } from "zod";
import { readTextIfExists } from "../infra/fs.ts";

const findingSchema = z.object({
  file: z.string().trim().min(1),
  issue: z.string().trim().min(1),
  line: z.int().positive().optional(),
});

const verdictSchema = z
  .object({
    pass: z.boolean(),
    findings: z.array(findingSchema).default([]),
  })
  .refine((verdict) => verdict.pass || verdict.findings.length > 0, {
    message: "must list at least one finding when pass is false",
    path: ["findings"],
  });

export type Verdict = z.output<typeof verdictSchema>;
export type Finding = z.output<typeof findingSchema>;

export type VerdictReading = { ok: true; verdict: Verdict } | { ok: false; problem: string };

export const VERDICT_EXAMPLE = '{ "pass": false, "findings": [{ "file": "src/x.ts", "line": 42, "issue": "..." }] }';

export async function readVerdict(path: string): Promise<VerdictReading> {
  const content = await readTextIfExists(path);
  if (content === null) {
    return { ok: false, problem: "the file does not exist" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch (error) {
    return { ok: false, problem: `the file is not valid JSON (${(error as Error).message})` };
  }
  const result = verdictSchema.safeParse(parsed);
  if (!result.success) {
    const details = result.error.issues.map((issue) => {
      const path = issue.path.map(String).join(".");
      return path === "" ? issue.message : `${path}: ${issue.message}`;
    });
    return { ok: false, problem: `the content does not match the schema (${details.join("; ")})` };
  }
  return { ok: true, verdict: result.data };
}
