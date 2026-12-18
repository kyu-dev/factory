# AGENTS.md

Factory is a TypeScript CLI that runs software factories (agents and gates) in git worktrees. `herdr/` holds a mod for the herdr desktop app that shows the runs.

## Check

`pnpm run typecheck && pnpm run test && herdr-app check herdr`

## Architecture

- Layers, each importing only from itself and the layers after it: `cli` → `run` → `project` → `factory` → `harness` → `infra` → `errors`. `test/architecture.test.ts` enforces it: fix the code, never the test.
- Only `src/infra` starts processes.
- `src/factory/` turns `factory.yaml` into a `Factory` without touching the disk; only `load.ts` reads files and checks the machine.
- The JSON printed with `--json` is the contract of the herdr mod and of orchestrator agents. Change `run/summary.ts` or `run/details.ts` and `herdr/model.js` in the same commit.
- In `herdr/`, logic goes in `model.js`, tested in `test/herdr/`; the other files only render and call herdr.

## Code

- No comments, except tool directives.
- No magic values: timeouts, retries, sizes, intervals and non-trivial patterns are named constants at the top of the file that uses them. Layout values of the herdr views stay inline.
- No `any`. Data read from outside the code (factory.yaml, files written by agents, JSON from the CLI) is checked with zod, never cast.
- Functions stay under 40 lines and 3 levels of nesting. Split by job, never only to shorten.
- No interface with a single implementation, no wrapper that only forwards, no re-export file.
- Reuse the helpers of `src/infra` and the patterns already in the code before adding new ones.

## Tests

Every fix and every new branch of logic gets a test that fails without it. Tests use real git repositories and fake harness binaries (`test/harness/fake-binary.ts`), never a real model.
