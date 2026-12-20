---
name: factory-configure
description: Analyze a repository and write its project.json (setup, checks, harnesses), then validate it. Use after `factory init`, when the user wants to change how the factory works, or when `factory validate` reports errors.
---

# Configure a factory

The configuration of a project is `~/.factory/projects/<id>/project.json`. `factory validate --json` prints its path in `config`.

The pipeline is fixed: `setup → coder → checks → reviewer → commit`. `project.json` describes the repository, the commands, the harnesses, and optional project instructions. The built-in prompts are never replaced.

## 1. Analyze the repository

Find, without guessing:

- How dependencies are installed (lockfiles, Makefile, README, CI configuration). These commands become `setup`.
- How the code is checked: tests, lint, type checking. Prefer the commands CI runs. These become `checks`.
- Anything the commands need: services, generated files, environment files. Git-ignored `.env*` files of the repository are copied into each worktree automatically, at every depth.

## 2. Write project.json

```json
{
  "project": "/absolute/path/to/repository",
  "setup": ["npm ci"],
  "checks": ["npm run lint", "npm test"],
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

Semantics to respect:

- `coder.harness` and `reviewer.harness` are `claude-code` or `pi`. `model`, `args`, `timeout` (`90s`, `30m`, `2h`, at most `24h`) and `instructions` are optional. Coder timeout defaults to `2h`, reviewer to `30m`.
- `instructions` is non-empty text appended to the built-in prompt under `## Project instructions` (review skill, findings that block the review, commit message format). It never replaces the built-in prompt. Omit it to keep that prompt only. `factory init` does not write it.
- Omit `reviewer` to commit as soon as the checks pass. There is no review step.
- `checks` run after every coder pass. A failure sends the command output back to the coder. All commands run, so the feedback is complete. They must end on their own: never use watch modes (`vitest` without `run`, `jest --watch`). Each command has a fixed `30m` limit.
- `maxIterations` (default 3) is how many times a failed check, a rejecting reviewer, or a coder error may send the work back. The next failure stops the run. A reviewer error stops the run immediately.
- The reviewer writes `{ "pass": bool, "findings": [{ "file", "issue", "line"? }] }` and must not modify the worktree. The factory checks the git tree afterwards and reverts any change.
- The factory commits once, after the pipeline succeeds. Agents never commit.
- Unknown keys are rejected. Do not add a flow, prompt templates, or placeholders. Project-specific guidance goes in `instructions`.

## 3. Validate until clean

```bash
factory validate --json
```

Exit code 0 means valid. Exit code 3 means invalid: each entry of `errors` has `path` (for example `coder.timeout`), `line`, `column` and a `message` that says what to change. Fix every error and validate again. Address `warnings` too: empty `checks` means the run commits without running a command.

Do not add or remove `checks` or `reviewer` while a run is in progress: resume refuses with `FLOW_CHANGED`. Changing commands, models, args, timeouts or instructions is fine.
