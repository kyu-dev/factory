---
name: factory-run
description: Launch a Factory software factory run on a task or a spec and follow it to completion. Use when the user asks to build, implement or fix something with Factory or with the factory, or to run a spec from the project memory.
---

# Run a Factory factory

A run creates an isolated git worktree on branch `factory/<run-id>`, runs the setup commands, then executes the flow of `factory.yaml`. It commits after each gate that passes and leaves the branch in the worktree when it ends.

## 1. Check the factory

```bash
factory validate --json
```

Do not launch a run while `valid` is false: fix `factory.yaml` first (see the `factory-configure` skill).

## 2. Write the task

The task is free text injected into the agent prompts. Make it self-contained: the agents only see the task, the repository and the feedback of failed steps.

For anything longer than a few sentences, write a spec in the project memory directory, `~/.factory/projects/<id>/memory/`, and point the task to it with its absolute path: `"Implement the spec in /Users/me/.factory/projects/app/memory/search.md"`.

## 3. Launch

Prefer a background run so you stay free to monitor it:

```bash
factory run "<task>" --detach --json
```

It prints the run summary once the run has started; keep its `id`. Without `--detach`, the command blocks until the run ends, prints progress on stderr and the summary on stdout.

Options: `--project <id>` to target a project from outside its repository.

## 4. Follow the run

```bash
factory status <run-id> --json
```

Poll it at a pace that matches the work (agent steps take minutes). Key fields: `status`, `step` (current step), `failures` (failures handled per step), `error`, `feedback` (what the current step must address), `checkpoints` (commits), `worktree`, `branch`, `paths.events` (JSONL history of the run).

When the run ends, report to the user: final status, the branch and worktree, the commits, and for failures the error. Use the `factory-status` skill to decide what to do with failed or interrupted runs.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | Success (for a foreground run: the run succeeded). |
| 1 | The run failed. |
| 2 | Invalid arguments (`USAGE`). |
| 3 | Invalid `factory.yaml` (`INVALID_CONFIG`): run `factory validate --json`. |
| 4 | Project, repository or run not found. |
| 5 | Conflict: run locked by another process, not resumable, recursion (`RECURSIVE_RUN`), flow changed. |
| 6 | The run was interrupted. |
| 7 | Environment failure (git, state files, background start). |

`RECURSIVE_RUN` means you are inside a Factory run (an agent of a factory): factories cannot be launched from there.
