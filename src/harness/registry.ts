import { ClaudeCodeHarness } from "./claude-code.ts";
import type { Harness, HarnessName, HarnessRegistry } from "./harness.ts";
import { PiHarness } from "./pi.ts";

export function createHarnessRegistry(): HarnessRegistry {
  const harnesses: Harness[] = [new ClaudeCodeHarness(), new PiHarness()];
  return new Map<HarnessName, Harness>(harnesses.map((harness) => [harness.name, harness]));
}
