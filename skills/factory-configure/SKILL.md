---
name: factory-configure
description: Analyze a repository and write its factory.yaml (agents, flow, gates, setup), then validate it. Use after `factory init`, when the user wants to change how the factory works, or when `factory validate` reports errors.
---

# Configure a factory

The factory of a project is `~/.factory/projects/<id>/factory.yaml`. `factory validate --json` prints its path in `factory`.

## 1. Analyze the repository

Find, without guessing:

- How dependencies are installed (lockfiles, Makefile, README, CI configuration). These commands become `setup`.
- How the code is checked: tests, lint, type checking, build. Prefer the commands CI runs. These become gates.
- Anything the commands need: services, generated files, environment files. Git-ignored `.env*` files of the repository are copied into each worktree automatically, at every depth.

## 2. Write factory.yaml

```yaml
project: /absolute/path/to/repository   # the git root; links the repository to this project

setup:                                  # run once in each new worktree, before the flow
  - npm ci

agents:
  coder:
    harness: claude-code                # claude-code or pi
    prompt: |
      Implement this task: {{task}}
      Add tests for the behavior you change.
    model: opus                         # optional, passed to the harness
    args: ["--effort", "high"]          # optional extra CLI arguments of the harness
  reviewer:
    harness: claude-code
    prompt: |
      Review the changes made for this task: {{task}}
    verdict: true                       # this agent judges: it must write a verdict file

flow:
  - agent: coder
    on_fail: retry                      # retry the step on failure
    max: 2                              # times on_fail may fire for this step (default 3)
  - gate:                               # shell commands (/bin/sh) run in the worktree
      - npm run lint
      - npm test
    on_fail: coder                      # send the logs of the failed commands back to coder
    timeout: 10m                        # limit per command (default 30m; agents: per call, default 2h)
  - agent: reviewer
    on_fail: coder                      # send the findings back to coder
    max: 2
```

Semantics to respect:

- Steps run in order. `on_fail: retry` re-runs the step; `on_fail: <agent>` jumps back to the nearest earlier step of that agent with the failure as feedback, then the flow continues from there. Without `on_fail`, a failure stops the run.
- A gate fails when any of its commands exits non-zero or runs past its `timeout`; all its commands run so the feedback is complete. Gate commands must end on their own: never use watch modes (`vitest` without `run`, `jest --watch`).
- An agent with `verdict: true` writes `{ "pass": bool, "findings": [{ "file", "issue", "line"? }] }` to a file whose path the factory gives it; `pass: false` is a failure whose findings become the feedback. The factory adds these instructions to the prompt itself.
- An agent without verdict only fails when its harness errors; such errors are only retried (`on_fail: retry`), never sent to another agent.
- The factory commits after each gate that passes. Changes made after the last gate are never committed, so end the flow with a gate or a judge.
- `{{task}}` is the only placeholder. When a prompt does not use it, the task is appended to the prompt.
- Agents never commit: the factory tells them so and commits itself.
- YAML reads `true`, `false` and numbers as non-strings: quote commands like `"true"`.

## 3. Validate until clean

```bash
factory validate --json
```

Exit code 0 means valid. Exit code 3 means invalid: each entry of `errors` has `path` (for example `flow[1].on_fail`), `line`, `column` and a `message` that says what to change. Fix every error and validate again. Address `warnings` too: they describe factories that run but do not do what is usually intended.
