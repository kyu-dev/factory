# Factory

`factory` is a minimal TypeScript CLI runner that executes coding harnesses (`claude-code`, `pi`) inside isolated git worktrees with deterministic checks and resumable JSON state.

## Scope

- One fixed pipeline in TypeScript, set in stone: `setup (worktree + branch + env files) -> loop(coder -> gates -> commit -> read-only reviewer)`. The run ends when the reviewer accepts; opening a PR/MR comes later.
- Only two extension points: the `Harness` adapter interface and `~/.factory/projects/<id>/factory.json`. Its only settings: the target repo path, its `gates` commands (written by hand or by an agent reading the target repo), the harness and model of each LLM step (coder, reviewer), and one iteration budget for the whole run (default 3, one iteration = one coder pass).
- No workflow DSL, no YAML flow engine, no agent frameworks (no LangChain, Mastra, or LangGraph), no extra config options.

## Commands

- `pnpm run check` is the single source of truth: lint, format, typecheck, tests, and build. Do not claim work is done unless it exits 0.
- Run `pnpm build` before exercising the global CLI binary.
- The herdr panel lives in `herdr/` (linked as `~/.config/herdr-app/mods/factory`). It only calls `factory runs --all --json`, `factory projects --json` and `factory config --set` (typed by `RunView` and `ProjectView`), never the files. After a change, `herdr-app check ~/.config/herdr-app/mods/factory` must pass. herdr does not see edits behind the link: reload the panel with `ln -sfn "$PWD/herdr" ~/.config/herdr-app/mods/factory`.

## Architecture & Invariants

- Clients: `herdr panel -> CLI (--json) -> core`. The CLI is the only in-process client of the core (`startRun`, `resumeRun` in `src/loop.ts`); `src/cli/run-view.ts` defines the `--json` contract the panel reads. The panel runs in another runtime, so it only calls `factory ... --json` and never reads run files for data. A run is its own process, so it survives the panel closing.
- Strict one-way layers: `cli -> run -> steps -> harness | project | infra` (`src/cli.ts` and `src/cli/` are `cli`, `src/loop.ts` and `src/run/` are `run`). Never invert or bypass them.
- `src/loop.ts` only loops: execute the current step, then apply `nextState`. Every decision (step order, iteration budget, success, failure, interruption, resumability) lives in the pure functions of `src/run/transitions.ts`; `src/run/execute-step.ts` maps each step to its code and returns an outcome.
- The current step is persisted in `state.json`, so `factory resume` restarts exactly the step that was running.
- Verify observed facts, never LLM claims: check real exit codes, and validate `factory.json` / `state.json` / `verdict.json` with `zod`. The reviewer is read-only by construction: the worktree is snapshotted before the review and restored after it, even when it crashes or is stopped.
- Persist state atomically on disk (write temp file + rename) so `factory resume` recovers cleanly after a crash.
- No new dependency or abstraction before a second real caller.
- If a rule can be enforced by TypeScript, the linter, or a test, put it there instead of adding prose here.
- No code comments: the code must explain itself by design.

## Workflow & TDD

- Work on a dedicated branch and open a small pull request to `master`. Never push directly to `master`, never force-push, and never merge your own PR.
- Every bug fix starts with a failing test that reproduces the bug before applying the fix.
- Prefer a few fast integration tests on real temporary git repos over heavy mocks. Test behavior, not implementation details.
- Commit messages: lowercase conventional commits (`feat:`, `fix:`, `refactor:`, `test:`, `chore:`), one line, atomic scope.
