#!/usr/bin/env node
import { fileURLToPath } from "node:url";
import { main } from "./cli/main.js";

for (const stream of [process.stdout, process.stderr]) {
  stream.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code !== "EPIPE") throw error;
  });
}

process.exitCode = await main(process.argv.slice(2), fileURLToPath(import.meta.url));
