# Factory

A lightweight orchestration layer on top of coding harnesses (Claude Code, Pi). It runs a **software factory** end to end: you define agents and the path their work follows in a YAML file, then launch runs on tasks.

```bash
cd my-repository
factory init                       # creates ~/.factory/projects/my-repository/factory.yaml
factory validate                   # precise errors, with line numbers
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
  factory.yaml   the factory definition
  worktrees/     one isolated git worktree per run
  runs/          state, events and logs of every run
  memory/        specs, context, useful files
```

The project id defaults to the repository name. `project:` in `factory.yaml` is the link between a repository and its project: commands run inside a repository find the project whose `project:` is that repository root.

## factory.yaml

```yaml
project: /Users/me/code/my-repository

setup:                       # run once in each new worktree, before the flow
  - npm ci

agents:
  coder:
    harness: claude-code     # claude-code | pi
    prompt: |
      Implement this task: {{task}}
    model: opus              # optional
    args: ["--effort", "high"]  # optional extra arguments for the harness CLI

  reviewer:
    harness: claude-code
    prompt: "Review the changes made for this task: {{task}}"
    verdict: true            # a judge: its verdict decides whether the step passes

flow:
  - agent: coder
    on_fail: retry
    max: 3

  - gate:
      - npm test
      - npm run lint
    on_fail: coder

  - agent: reviewer
    on_fail: coder
    max: 2
```

| Field | Meaning |
|---|---|
| `project` | Absolute path of the repository root. |
| `setup` | Shell commands run once when the worktree is created. A failure stops the run; fix the cause and `factory resume`. `factory init` fills it from the lockfiles it finds (`package-lock.json` → `npm ci`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lock`, `uv.lock` → `uv sync`, `poetry.lock`, `go.mod` → `go mod download`, `Cargo.lock` → `cargo fetch`, `Gemfile.lock`, `composer.lock`). |
| `agents.<name>.harness` | `claude-code` or `pi`. |
| `agents.<name>.prompt` | Instructions. `{{task}}` is replaced by the task; when absent, the task is appended. |
| `agents.<name>.verdict` | `true` for judges (see below). Default `false`. |
| `agents.<name>.model` / `args` | Passed to the harness CLI. |
| `flow[].agent` | Runs an agent. |
| `flow[].gate` | Runs shell commands (`/bin/sh -c`) in the worktree. All of them run; the gate fails if any exits non-zero. |
| `flow[].on_fail` | `retry` re-runs the step. `<agent>` jumps back to the nearest earlier step of that agent, with the failure as feedback, and the flow continues from there. Absent: a failure stops the run. |
| `flow[].max` | How many times `on_fail` may fire for this step over the run (default 3). The next failure stops the run. |
| `flow[].timeout` | Time limit as `90s`, `30m` or `2h` (at most `24h`): for each harness call of an agent (default `2h`), for each command of a gate (default `30m`). A process past its limit is stopped: an agent errors, a gate command fails with `timed out` in its feedback. Setup commands have a fixed `1h` limit. |

`factory validate` rejects unknown keys (with suggestions), unknown agents, `on_fail` targets that do not run earlier, `max` without `on_fail`, invalid timeouts, unknown placeholders, and checks that the repository and the harness binaries exist. It warns about unused agents, flows without gate (nothing is ever committed) and agents whose changes come after the last gate.

## How a run works

1. **Worktree.** `factory run "<task>"` creates the run `<run-id>` and a git worktree on branch `factory/<run-id>` from the current `HEAD` of the repository (uncommitted changes are not included). Every `.env*` file ignored by git is copied into it, at every depth, so monorepos keep their environment files. A file is copied only if it is also ignored in the worktree: a rule that exists only in an uncommitted `.gitignore` would otherwise let the factory commit the file, so such files are skipped and reported.
2. **Setup.** The `setup` commands run in the worktree.
3. **Flow.** Steps run in order. A step passes, fails (red gate, rejecting judge) or errors (the harness failed or timed out). Every agent is told where the worktree is, how to see the changes of the run, and where the project memory is: a task such as `"implement memory/spec.md"` points to `~/.factory/projects/<id>/memory/spec.md`.
4. **Feedback.** When `on_fail` sends work back to an agent, the failure is injected into that agent's prompt: the tail of each failed gate command (with the path of the full log), or the findings of the judge. A retried agent receives its own error, after the feedback it was given before.
5. **Judges.** An agent with `verdict: true` must write `runs/<run-id>/<NNNN>-<step>/verdict.json`:

   ```json
   { "pass": false, "findings": [{ "file": "src/x.ts", "line": 12, "issue": "..." }] }
   ```

   The factory gives the path in the prompt (and in `FACTORY_VERDICT_PATH`). Judges are told never to modify the worktree and to report every problem as a finding. A missing or invalid file gets one repair request with the validation error; if it is still invalid, the step errors. `pass: false` requires at least one finding.
6. **Errors.** Harness errors (crash, API error, exhausted credits) are retried when `on_fail: retry`; they are never sent to another agent, so a judge that crashes stops the run instead of bouncing work back to the coder.
7. **Commits.** Agents are told never to commit. The factory commits all changes each time a gate passes. The message comes from the agents: every agent except judges is asked to write one describing all uncommitted changes, following the conventions of the repository, to `runs/<run-id>/<NNNN>-<step>/commit-message.txt`. The last one written since the previous gate is used; without one, the subject is `factory: checkpoint`. The factory adds `Factory-Run` and `Factory-Step` trailers. Repository hooks are skipped: gates are the checks.
8. **Sessions.** Each agent keeps one harness session for the whole run: a coder sent back by a gate or a judge resumes its own context. Judges have their own sessions. A new run starts new sessions. Agents receive the parent trace variables of the Langfuse plugins for Claude Code and Pi (`CC_LANGFUSE_TRACEPARENT`, `LANGFUSE_PI_PARENT_*`), so every agent call of a run lands in one trace tagged `factory`, one span per step execution.
9. **End.** The branch stays in the worktree. The factory never pushes or merges. Once the work is merged or no longer wanted, `factory clean <run-id>` removes the worktree and the branch of a succeeded or abandoned run; the run history stays, and the commits stay listed in `factory status`.

The state of a run is `runs/<run-id>/state.json` (current step, failure counters, pending feedback and commit message, sessions, commits). `factory resume <run-id>` continues an interrupted or failed run from the step where it stopped, in the same worktree and sessions; the step that failed gets a fresh failure budget. A run is executed by one process at a time (lock per run). Changing the flow under a run in progress is refused (`FLOW_CHANGED`); fixing commands or prompts is fine.

Every run directory holds `events.jsonl` (history), `setup.log`, `process.log` (background runs) and one directory per step execution: `gate.log` for gates; `agent.prompt.md`, `agent.output.md`, `agent.events.jsonl`, `agent.stderr.log`, `commit-message.txt` and `verdict.json` for agents.

## CLI

Every command accepts `--json` (one JSON document on stdout; progress goes to stderr) and never prompts.

| Command | Purpose |
|---|---|
| `factory init [--id <id>] [--harness claude-code\|pi]` | Create the project of the current repository. |
| `factory validate [--project <id>]` | Check `factory.yaml`. |
| `factory run "<task>" [--detach] [--project <id>]` | Start a run. `--detach` returns once the run has started in the background. |
| `factory resume <run-id> [--detach]` | Resume an interrupted, failed or queued run. |
| `factory status [<run-id>] [--project <id>]` | Show a run (default: the latest of the project). |
| `factory runs [--project <id>] [--all] [--limit <n>]` | List runs, newest first. |
| `factory stop <run-id> [--timeout <seconds>]` | Interrupt a running run (resumable). |
| `factory abandon <run-id>` | Mark a run as never to be resumed. |
| `factory clean <run-id>` | Remove the worktree and the branch of a succeeded or abandoned run. |

The JSON output is the only contract for clients: do not parse `state.json`, `events.jsonl` or `factory.yaml`. `factory status --json` also gives three fields that `factory runs --json` does not:

- `flow`: the steps of the run, in order, from the run's own copy of `factory.yaml` (`null` when that copy is missing or invalid). Each step is `{ "id", "kind": "agent" | "gate", "agent", "verdict", "commands", "onFail" }`: `agent` and `verdict` are `null` for gates, `commands` is `null` for agents. `onFail` is `null` without `on_fail`, else `{ "action": "retry" | "goto", "target", "max" }`, where `target` is the step itself for `retry` and the step it goes back to for `goto`.
- `setup`: `null` before the setup started, else `{ "startedAt", "finishedAt", "ok" }` (`finishedAt` and `ok` are `null` while it runs).
- `executions`: every step execution, oldest first: `{ "sequence", "stepId", "kind", "startedAt", "finishedAt", "outcome", "summary", "directory", "failure", "commit" }`. `outcome` is `passed`, `rejected` or `errored`; it is `null`, with `finishedAt` and `summary`, while the step runs or when the run stopped during it. `failure` is what `on_fail` did after this execution, `{ "action", "target", "failures", "max" }`, else `null`. `commit` is the commit made after this execution (gates only), else `null`. `directory` is `runs/<run-id>/<NNNN>-<step>`, with the log files of the execution.

Errors are printed as `{ "error": { "code", "message", "details"? } }` with `--json`. Exit codes are stable:

| Code | Meaning |
|---|---|
| 0 | Success. |
| 1 | The run failed (or was abandoned). |
| 2 | Usage error. |
| 3 | Invalid configuration or unavailable harness. |
| 4 | Repository, project or run not found. |
| 5 | Conflict: already initialized, run locked, not resumable or not finished, flow changed, recursive run. |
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
| `factory-configure` | Analyze the repository and write `factory.yaml`. |
| `factory-run` | Launch a run on a task or a spec. |
| `factory-status` | Monitor runs and decide: resume, abandon, report. |

Processes started by the factory receive `FACTORY_RUN_ID`, `FACTORY_PROJECT` and `FACTORY_WORKTREE`. `factory run` and `factory resume` refuse to start when `FACTORY_RUN_ID` is set: an agent of a factory cannot launch a factory.

Claude Code agents run with `--permission-mode bypassPermissions` so that they can work unattended inside their worktree; pass another mode through `args` if you need one.

## Watching runs in Herdr

`herdr/` is a mod for the Herdr desktop app: a panel that shows the runs of every project, draws the flow of the selected run live and acts on runs.

- **Runs**: running runs first, then the newest, at most 20. Each row shows the status, the project, the task, the current step and the elapsed time. A click selects a run; by default, the most recent running run, else the most recent run.
- **Selected run**: task, status, branch, commits, total time, then the flow as a chain of steps. Each step is pending, running, passed, rejected or errored, with the number of executions when more than one, where `on_fail` goes back (`↩ coder`, `↻ retry`) and the failures used out of `max`. The setup comes first while it runs or when it failed. A click on a step shows the files of its latest execution: output, gate log, verdict, commit message, prompt.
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
