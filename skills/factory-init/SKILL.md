---
name: factory-init
description: Initialize Factory for a git repository so that software factory runs can be launched on it. Use when the user wants to set up Factory or a software factory on a repository, or when a factory command fails with PROJECT_NOT_FOUND.
---

# Initialize a Factory project

Factory keeps everything under `~/.factory/projects/<id>/` (or `$FACTORY_HOME`), never in the repository:

```
~/.factory/projects/<id>/
  factory.yaml   factory definition (agents, flow, setup)
  worktrees/     one isolated git worktree per run
  runs/          state, events and logs of every run
  memory/        specs and context files that tasks can point to
```

## Steps

1. Work from the repository root or any directory inside it.
2. Initialize:

   ```bash
   factory init --json
   ```

   Options: `--harness claude-code|pi` (harness of the generated agents, default `claude-code`), `--id <id>` (project id, default: the repository name; required when another repository already uses that name).

3. Read the JSON result: `factory` is the path of the generated `factory.yaml`, `setup` the install commands detected from lockfiles, `gates` the check commands detected from the tooling, `warnings` what still needs attention (for example a flow without gate).
4. Continue with the `factory-configure` skill to adapt `factory.yaml` to the repository, then check it with `factory validate --json`.

## Errors

Every command prints `{ "error": { "code", "message" } }` on stdout with `--json`.

| Exit code | Codes | Meaning |
|---|---|---|
| 4 | `NOT_A_GIT_REPOSITORY` | Run the command inside a git repository. |
| 5 | `PROJECT_EXISTS` | The repository is already initialized (the message gives the project id), or the id is taken: pass `--id`. |
| 2 | `USAGE` | Invalid arguments or project id. |
