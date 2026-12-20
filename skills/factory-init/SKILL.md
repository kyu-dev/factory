---
name: factory-init
description: Initialize the factory for a git repository so that runs can be launched on it. Use when the user wants to set up a software factory on a repository, or when a factory command fails with PROJECT_NOT_FOUND.
---

# Initialize a factory project

The factory keeps everything under `~/.factory/projects/<id>/` (or `$FACTORY_HOME`), never in the repository:

```
~/.factory/projects/<id>/
  project.json   project configuration (repo, setup, checks, harnesses)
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

   Options: `--harness claude-code|pi` (harness of the coder and the reviewer, default `claude-code`), `--id <id>` (project id, default: the repository name; required when another repository already uses that name).

3. Read the JSON result: `config` is the path of the generated `project.json`, `setup` the install commands detected from lockfiles, `checks` the check commands detected from the tooling, `warnings` what still needs attention (for example empty checks).
4. Continue with the `factory-configure` skill to adapt `project.json` to the repository, then check it with `factory validate --json`.

## Errors

Every command prints `{ "error": { "code", "message" } }` on stdout with `--json`.

| Exit code | Codes | Meaning |
|---|---|---|
| 4 | `NOT_A_GIT_REPOSITORY` | Run the command inside a git repository. |
| 5 | `PROJECT_EXISTS` | The repository is already initialized (the message gives the project id), or the id is taken: pass `--id`. |
| 2 | `USAGE` | Invalid arguments or project id. |
