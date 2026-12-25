# pi-rules

Pi coding agent extension that keeps the agent honest about project rules.

## What it does

- **Rules reminder**: before every turn, appends a short `<rules_check>` section to the end of the system prompt asking the model to re-read `<project_instructions>` (your `AGENTS.md` / context files) and verify it is following all instructions — including obtaining agreement before side-effect actions, confirming plans, and checking for private data before commits/pushes.

The reminder text is generic: it references the loaded instruction sections instead of duplicating specific rules, so it adapts automatically when `AGENTS.md` changes. The section is static, so Pi's section diffing keeps it cache-friendly after the first turn.

## Planned

- **Permission gate**: deterministic `tool_call` hooks that block side-effect commands (`npm i`, `winget`, `git commit/push`, `rm`, ...) without explicit user agreement, and run a private-data scan on staged changes before commits.

## Install

```sh
pi install git:github.com/vrifmus/pi-rules
```

## License

MIT
