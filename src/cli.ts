#!/usr/bin/env node
import { fileURLToPath } from "node:url";
import { main } from "./cli/main.ts";

for (const stream of [process.stdout, process.stderr]) {
  stream.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code !== "EPIPE") {
      throw error;
    }
  });
}

process.exitCode = await main({
  argv: process.argv,
  env: process.env,
  cwd: process.cwd(),
  entryPoint: fileURLToPath(import.meta.url),
  streams: {
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
  },
});
