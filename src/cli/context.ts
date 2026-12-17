import type { HarnessRegistry } from "../harness/harness.ts";
import type { ExitCodeValue } from "./exit-codes.ts";
import type { Output } from "./output.ts";

export interface CommandContext {
  output: Output;
  home: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  harnesses: HarnessRegistry;
  entryPoint: string;
  clock: () => Date;
}

export type CommandHandler = (context: CommandContext) => Promise<ExitCodeValue>;

export type CommandRunner = (handler: CommandHandler) => Promise<void>;
