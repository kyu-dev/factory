# Factory

A lightweight orchestration layer on top of coding harnesses (Claude Code, Pi). It runs a **software factory** end to end: a fixed pipeline in an isolated git worktree, then leaves the branch for you to review.

```bash
cd my-repository
factory init                       # creates ~/.factory/projects/my-repository/project.json
factory validate                   # precise errors
factory run "Add a --verbose flag to the CLI"
```

## Install

Requirements: macOS or Linux, Node.js 22.18+, git, and the harnesses your agents use (`claude`, `pi`) in `PATH`.

```bash
pnpm install
pnpm build
pnpm link --global    # or: npm install --global .
```

## Where it lives

Nothing is written to your repositories. Everything lives in `~/.factory` (override with `FACTORY_HOME`):

```
~/.factory/projects/<id>/
  project.json   the project configuration
  worktrees/     one isolated git worktree per run
  runs/          state, events and logs of every run
  memory/        specs, context, useful files
```

The project id defaults to the repository name. `project` in `project.json` is the link between a repository and its project: commands run inside a repository find the project whose `project` is that repository root.

## project.json

```json
{
  "project": "/Users/me/code/my-repository",
  "setup": ["pnpm install --frozen-lockfile"],
  "checks": ["pnpm run typecheck", "pnpm test"],
  "coder": {
    "harness": "claude-code",
    "model": "opus",
    "args": ["--effort", "high"],
    "timeout": "2h"
  },
  "reviewer": {
    "harness": "claude-code",
    "timeout": "30m",
    "instructions": "Use the ponytail-review skill. A missing test blocks the review."
  },
  "maxIterations": 3
}
```

| Field | Meaning |
|---|---|
| `project` | Absolute path of the repository root. |
| `setup` | Shell commands run once when the worktree is created. A failure stops the run; fix the cause and `factory resume`. `factory init` fills it from the lockfiles it finds (`package-lock.json` → `npm ci`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lock`, `uv.lock` → `uv sync`, `poetry.lock`, `go.mod` → `go mod download`, `Cargo.lock` → `cargo fetch`, `Gemfile.lock`, `composer.lock`). |
| `checks` | Shell commands (`/bin/sh -c`) run in the worktree after each coder pass. All of them run; the check fails if any exits non-zero. Each command has a `30m` limit. |
| `coder` / `reviewer` | `harness` is `claude-code` or `pi`. `model` and `args` are passed to the harness CLI. `timeout` is `90s`, `30m` or `2h` (at most `24h`): coder defaults to `2h`, reviewer to `30m`. Optional `instructions` (non-empty) is appended to the built-in prompt under `## Project instructions`; it never replaces that prompt. `factory init` does not write it. |
| `reviewer` | Optional. When absent, the run commits after the checks pass. |
| `maxIterations` | How many times a failed check, a rejecting reviewer, or a coder error may send the work back (default 3). The next failure stops the run. |

`factory validate` rejects unknown keys, invalid timeouts and a `project` that is not the git root, and checks that the harness binaries exist. It warns when `checks` is empty: the run then commits without running a command.

## How a run works

The pipeline is fixed: `setup → coder → checks → reviewer → commit`.

1. **Worktree.** `factory run "<task>"` creates the run `<run-id>` and a git worktree on branch `factory/<run-id>` from the current `HEAD` of the repository (uncommitted changes are not included). Every `.env*` file ignored by git is copied into it, at every depth, so monorepos keep their environment files. A file is copied only if it is also ignored in the worktree: a rule that exists only in an uncommitted `.gitignore` would otherwise let the factory commit the file, so such files are skipped and reported.
2. **Setup.** The `setup` commands run in the worktree. Setup commands have a fixed `1h` limit.
3. **Coder.** The coder implements the task. It is told where the worktree is, how to see the changes of the run, and where the project memory is: a task such as `"implement memory/spec.md"` points to `~/.factory/projects/<id>/memory/spec.md`. It writes a commit message; it never commits.
4. **Checks.** The `checks` commands run. A failure is injected into the coder's prompt (the tail of each failed command, with the path of the full log) and the coder runs again, up to `maxIterations`.
5. **Reviewer.** When configured, the reviewer writes `runs/<run-id>/<NNNN>-reviewer/verdict.json`:

   ```json
   { "pass": false, "findings": [{ "file": "src/x.ts", "line": 12, "issue": "..." }] }
   ```

   The factory gives the path in the prompt (and in `FACTORY_VERDICT_PATH`). The reviewer is told never to modify the worktree. After it finishes, the factory compares the git tree and reverts any change; a modified worktree fails the run. A missing or invalid verdict gets one repair request; if it is still invalid, the step errors. `pass: false` requires at least one finding and sends the findings back to the coder. A reviewer error (crash, invalid verdict, edited worktree) stops the run instead of bouncing work back.
6. **Coder errors.** A harness error of the coder (crash, API error, exhausted credits) is retried, with the error appended to the feedback it already had. It is never sent to the reviewer.
7. **Commit.** Agents never commit. When the pipeline succeeds, the factory commits all changes. The message is the one the coder wrote; without one, the subject is `factory: checkpoint`. The factory adds `Factory-Run` and `Factory-Step` trailers. Repository hooks are skipped: the checks are the checks.
8. **Sessions.** The coder and the reviewer each keep one harness session for the whole run. A new run starts new sessions. Agents receive the parent trace variables of the Langfuse plugins for Claude Code and Pi (`CC_LANGFUSE_TRACEPARENT`, `LANGFUSE_PI_PARENT_*`), so every agent call of a run lands in one trace tagged `factory`, one span per step execution.
9. **End.** The branch stays in the worktree. The factory never pushes or merges. Once the work is merged or no longer wanted, `factory clean <run-id>` removes the worktree and the branch of a succeeded or abandoned run; the run history stays, and the commits stay listed in `factory status`.

The state of a run is `runs/<run-id>/state.json`. `factory resume <run-id>` continues an interrupted or failed run from the step where it stopped, in the same worktree and sessions; the step that failed gets a fresh iteration budget. A run is executed by one process at a time (lock per run). Adding or removing `checks` or `reviewer` under a run in progress is refused (`FLOW_CHANGED`); fixing commands, models, timeouts or instructions is fine.

Every run directory holds `events.jsonl` (history), `setup.log`, `process.log` (background runs), a copy of `project.json`, and one directory per step execution: `gate.log` for checks; `agent.prompt.md`, `agent.output.md`, `agent.events.jsonl`, `agent.stderr.log`, `commit-message.txt` and `verdict.json` for agents.

## CLI

Every command accepts `--json` (one JSON document on stdout; progress goes to stderr) and never prompts.

| Command | Purpose |
|---|---|
| `factory init [--id <id>] [--harness claude-code\|pi]` | Create the project of the current repository. |
| `factory validate [--project <id>]` | Check `project.json`. |
| `factory run "<task>" [--detach] [--project <id>]` | Start a run. `--detach` returns once the run has started in the background. |
| `factory resume <run-id> [--detach]` | Resume an interrupted, failed or queued run. |
| `factory status [<run-id>] [--project <id>]` | Show a run (default: the latest of the project). |
| `factory runs [--project <id>] [--all] [--limit <n>]` | List runs, newest first. |
| `factory stop <run-id> [--timeout <seconds>]` | Interrupt a running run (resumable). |
| `factory abandon <run-id>` | Mark a run as never to be resumed. |
| `factory clean <run-id>` | Remove the worktree and the branch of a succeeded or abandoned run. |

The JSON output is the only contract for clients: do not parse `state.json`, `events.jsonl` or `project.json`. `factory status --json` also gives three fields that `factory runs --json` does not:

- `flow`: the steps of the run, from the run's own copy of `project.json` (`null` when that copy is missing or invalid). Each step is `{ "id", "kind": "agent" | "gate", "agent", "verdict", "commands", "onFail" }`. The steps are `coder`, then `checks` when `checks` is not empty, then `reviewer` when configured. `onFail` is `{ "action": "retry" | "goto", "target", "max" }`: the coder retries itself; checks and the reviewer send the work back to the coder. `max` is `maxIterations`.
- `setup`: `null` before the setup started, else `{ "startedAt", "finishedAt", "ok" }` (`finishedAt` and `ok` are `null` while it runs).
- `executions`: every step execution, oldest first: `{ "sequence", "stepId", "kind", "startedAt", "finishedAt", "outcome", "summary", "directory", "failure", "commit" }`. `outcome` is `passed`, `rejected` or `errored`; it is `null`, with `finishedAt` and `summary`, while the step runs or when the run stopped during it. `failure` is what the pipeline did after this execution, `{ "action", "target", "failures", "max" }`, else `null`. `commit` is the commit made after the pipeline succeeded, attached to the last step, else `null`. `directory` is `runs/<run-id>/<NNNN>-<step>`.

Errors are printed as `{ "error": { "code", "message", "details"? } }` with `--json`. Exit codes are stable:

| Code | Meaning |
|---|---|
| 0 | Success. |
| 1 | The run failed (or was abandoned). |
| 2 | Usage error. |
| 3 | Invalid configuration or unavailable harness. |
| 4 | Repository, project or run not found. |
| 5 | Conflict: already initialized, run locked, not resumable or not finished, pipeline changed, recursive run. |
| 6 | The run was interrupted. |
| 7 | Environment failure: git, state files, background start. |
| 70 | Internal error. |

## Driving the factory with an agent

An orchestrator agent (Claude Code, Pi…) works above the factory: it initializes, configures, launches, monitors and resumes runs through the CLI, for example overnight. Install its skills with the [`skills` CLI](https://github.com/vercel-labs/skills), from a local clone or a GitHub `owner/repo`; `--global` installs them into `~/.agents/skills` and links them into the detected agents:

```bash
npx skills add <factory repository> --global
```

| Skill | Purpose |
|---|---|
| `factory-init` | Initialize a project. |
| `factory-configure` | Analyze the repository and write `project.json`. |
| `factory-run` | Launch a run on a task or a spec. |
| `factory-status` | Monitor runs and decide: resume, abandon, report. |

Processes started by the factory receive `FACTORY_RUN_ID`, `FACTORY_PROJECT` and `FACTORY_WORKTREE`. `factory run` and `factory resume` refuse to start when `FACTORY_RUN_ID` is set: an agent of a factory cannot launch a factory.

Claude Code agents run with `--permission-mode bypassPermissions` so that they can work unattended inside their worktree; pass another mode through `args` if you need one.

## Watching runs in Herdr

`herdr/` is a mod for the Herdr desktop app: a panel that shows the runs of every project, draws the pipeline of the selected run live and acts on runs.

- **Runs**: running runs first, then the newest, at most 20. Each row shows the status, the project, the task, the current step and the elapsed time. A click selects a run; by default, the most recent running run, else the most recent run.
- **Selected run**: task, status, branch, commits, total time, then the pipeline as a chain of steps. Each step is pending, running, passed, rejected or errored, with the number of executions when more than one, where a failure sends the work back (`↩ coder`, `↻ retry`) and the failures used out of `max`. The setup comes first while it runs or when it failed. A click on a step shows the files of its latest execution: output, gate log, verdict, commit message, prompt.
- **Actions**: Resume (queued, interrupted, failed), Stop (running) and Abandon (after a confirmation). A CLI error shows as a notification.
- **Notifications**: a run that ends while the panel watches it posts its final status; a click on it selects the run. The Dock badge counts the running runs.

The mod only uses the CLI (`factory runs --all --json`, `factory status <run-id> --json`, `factory resume|stop|abandon`), so `factory` must be in your `PATH`. It refreshes when the `runs` folder of a project changes, and every 10 seconds while the window is visible. Install it by linking the folder under the name `factory`:

```bash
ln -s <repository>/herdr ~/.config/herdr-app/mods/factory
```

Herdr docks it on the right the first time it sees it; the command palette entry "Factory runs" opens it too. A layout that shows its side panels from buttons can add the mod as one more panel, with `mods/factory/icon.svg` as the button icon.

## Development

```bash
pnpm test        # unit and integration tests (real git repositories, fake harnesses)
pnpm typecheck
pnpm factory --help   # run from the sources
herdr-app check herdr # check the Herdr mod
```
