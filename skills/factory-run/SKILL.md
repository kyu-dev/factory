---
name: factory-run
description: Launch a software factory run on a task or a spec and follow it to completion. Use when the user asks to build, implement or fix something with the factory, or to run a spec from the project memory.
---

# Run a factory

A run creates an isolated git worktree on branch `factory/<run-id>`, runs the setup commands, then the fixed pipeline: coder, checks, optional reviewer, one commit. It leaves the branch in the worktree when it ends.

## 1. Check the project

```bash
factory validate --json
```

Do not launch a run while `valid` is false: fix `project.json` first (see the `factory-configure` skill).

## 2. Write the task

The task is free text given to the coder and the reviewer. Make it self-contained: the agents only see the task, the repository and the feedback of failed steps.

For anything longer than a few sentences, write a spec in the project memory directory, `~/.factory/projects/<id>/memory/`, and point the task to it: `"implement memory/search.md"`.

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

Poll it at a pace that matches the work (agent steps take minutes). Key fields: `status`, `step` (current step: `coder`, `checks` or `reviewer`), `failures`, `error`, `feedback`, `checkpoints` (the commit), `worktree`, `branch`, `paths.events`.

When the run ends, report to the user: final status, the branch and worktree, the commit, and for failures the error. Use the `factory-status` skill to decide what to do with failed or interrupted runs.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | Success (for a foreground run: the run succeeded). |
| 1 | The run failed. |
| 2 | Invalid arguments (`USAGE`). |
| 3 | Invalid `project.json` (`INVALID_CONFIG`): run `factory validate --json`. |
| 4 | Project, repository or run not found. |
| 5 | Conflict: run locked by another process, not resumable, recursion (`RECURSIVE_RUN`), pipeline changed (`FLOW_CHANGED`). |
| 6 | The run was interrupted. |
| 7 | Environment failure (git, state files, background start). |

`RECURSIVE_RUN` means you are inside a run (an agent of a factory): factories cannot be launched from there.
