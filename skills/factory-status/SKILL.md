---
name: factory-status
description: Monitor factory runs and decide what to do with each one — wait, resume, stop, abandon — then report. Use when the user asks how the factory or a run is going, for a morning report of overnight runs, or to relaunch interrupted runs.
---

# Monitor factory runs

## Read the state

```bash
factory runs --json            # runs of the current repository's project, newest first
factory runs --all --json      # runs of every project
factory status <run-id> --json # one run in detail; without id: the latest run of the project
```

`status` is one of:

| Status | Meaning | Usual decision |
|---|---|---|
| `queued` | Created, never started. | `factory resume <id> --detach --json` |
| `running` | A live process executes it (`pid`). | Wait. `factory stop <id>` only if asked or clearly stuck. |
| `succeeded` | The pipeline completed and committed. | Report the branch, worktree and commits. Once the user merged or dropped it: `factory clean <id> --json`. |
| `failed` | A step failed past `maxIterations`, the reviewer errored, the setup failed, or an environment error occurred. | Diagnose, then resume or abandon. |
| `interrupted` | Stopped by a signal, a crash or a reboot. | Resume. |
| `abandoned` | Given up; never resumed. | `factory clean <id> --json` removes its worktree and branch. |

## Diagnose a failed run

Read `error.message` and `error.stepId` (null when the setup failed), then the logs in `paths.run`:

- `setup.log`: output of the setup commands.
- `<NNNN>-<step>/`: one directory per step execution, in order. Checks write `gate.log`. Agents write `agent.prompt.md`, `agent.output.md`, `agent.events.jsonl` (harness stream), `agent.stderr.log`, and the reviewer `verdict.json`.
- `events.jsonl`: the history of the run (steps, outcomes, feedback routing, the commit).
- `process.log`: output of a background run.

Then decide:

- A step that timed out (`timed out after` in the error or the gate log): a check command that never ends (watch mode, open handle) is a configuration fix; an agent that needs more time gets a larger `timeout` on `coder` or `reviewer`.
- Transient cause (credits exhausted, rate limit, network, machine asleep): `factory resume <id> --detach --json`. Resuming re-runs the failed step with a fresh iteration budget, in the same worktree and agent sessions.
- Fixable configuration (wrong setup or check command): fix `project.json` with the `factory-configure` skill, validate, then resume. Do not add or remove `checks` or `reviewer` of a run in progress: resume refuses with `FLOW_CHANGED`.
- The reviewer modified the worktree: the changes were reverted. Resume retries the reviewer. If it keeps editing files, abandon the run.
- Fixable environment (missing tool, service down): fix it, then resume.
- The task itself is wrong or the agents keep failing on it: `factory abandon <id> --json`, then report and, if appropriate, launch a new run with a better task or spec.

Do not resume the same failed run indefinitely: after two resumes that fail the same way, abandon it and report why.

## Report

For each run: id, task, status, branch and worktree, number of commits (`checkpoints`), and for failed or abandoned runs the cause in one sentence plus the decision taken. The factory never pushes or merges: the branch stays in the worktree for the user to review.

## Unattended (for example overnight)

For each project: list runs, resume `interrupted` and `queued` runs, diagnose `failed` runs as above, optionally launch new runs for specs waiting in `~/.factory/projects/<id>/memory/`, then write the report for the user.
