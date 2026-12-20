# Factory

`factory` is a minimal TypeScript CLI runner that executes coding harnesses (`claude-code`, `pi`) inside isolated git worktrees with deterministic checks and resumable JSON state.

## Scope

- One fixed pipeline in TypeScript, set in stone: `setup (worktree + branch + env files) -> loop(coder -> gates -> commit -> read-only reviewer)`. The run ends when the reviewer accepts; opening a PR/MR comes later.
- Only two extension points: the `Harness` adapter interface and `~/.factory/projects/<id>/factory.json`. Its only settings: the target repo path, its `gates` commands (written by hand or by an agent reading the target repo), the harness and model of each LLM step (coder, reviewer), and one iteration budget for the whole run (default 3, one iteration = one coder pass).
- No workflow DSL, no YAML flow engine, no agent frameworks (no LangChain, Mastra, or LangGraph), no extra config options.

## Commands

- `pnpm run check` is the single source of truth: lint, format, typecheck, tests, and build. Do not claim work is done unless it exits 0.
- Run `pnpm build` before exercising the global CLI binary.

## Architecture & Invariants

- Strict one-way layers: `cli -> run -> steps -> harness | project | infra` (`src/cli.ts` is `cli`, `src/loop.ts` is `run`). Never invert or bypass them (enforced by `tooling/layers.test.ts`).
- Keep decision logic (state transitions, retry/iteration rules, feedback building) pure and separate from IO so it tests without spawning processes.
- Verify observed facts, never LLM claims: check real exit codes, validate `factory.json` / `state.json` / `verdict.json` with `zod`, and enforce reviewer read-only via `git status --porcelain` before and after the step.
- Persist state atomically on disk (write temp file + rename) so `factory resume` recovers cleanly after a crash.
- No new dependency or abstraction before a second real caller.
- If a rule can be enforced by TypeScript, the linter, or a test, put it there instead of adding prose here.
- No code comments: the code must explain itself by design.

## Workflow & TDD

- Work on a dedicated branch and open a small pull request to `master`. Never push directly to `master`, never force-push, and never merge your own PR.
- Every bug fix starts with a failing test that reproduces the bug before applying the fix.
- Prefer a few fast integration tests on real temporary git repos over heavy mocks. Test behavior, not implementation details.
- Commit messages: lowercase conventional commits (`feat:`, `fix:`, `refactor:`, `test:`, `chore:`), one line, atomic scope.
