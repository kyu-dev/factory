import { errorMessage, FactoryError } from "../errors.ts";
import { ExitCode, exitCodeForError, type ExitCodeValue } from "./exit-codes.ts";

export interface Streams {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

export class Output {
  readonly json: boolean;
  private readonly streams: Streams;

  constructor(json: boolean, streams: Streams) {
    this.json = json;
    this.streams = streams;
  }

  result<T>(data: T, render: (data: T) => string): void {
    this.streams.stdout(this.json ? `${JSON.stringify(data, null, 2)}\n` : ensureNewline(render(data)));
  }

  progress(line: string): void {
    this.streams.stderr(ensureNewline(line));
  }

  failure(error: unknown): ExitCodeValue {
    const known = error instanceof FactoryError;
    const code = known ? error.code : "INTERNAL";
    const message = errorMessage(error);
    if (this.json) {
      const details = known ? error.details : undefined;
      const payload = { error: { code, message, ...(details === undefined ? {} : { details }) } };
      this.streams.stdout(`${JSON.stringify(payload, null, 2)}\n`);
    } else {
      this.streams.stderr(`error: ${message}\n`);
    }
    if (!known && error instanceof Error && error.stack !== undefined) {
      this.streams.stderr(`${error.stack}\n`);
    }
    return known ? exitCodeForError(error.code) : ExitCode.internal;
  }
}

function ensureNewline(text: string): string {
  return text.endsWith("\n") ? text : `${text}\n`;
}
