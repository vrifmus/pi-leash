# pi-rules

Pi coding agent extension that keeps the agent honest about project rules.

## What it does

Three independent features, each toggled in the config:

- **Reminder** (`reminder`): before every turn, appends a short `<rules_check>` section to the end of the system prompt asking the model to re-read `<project_instructions>` (your `AGENTS.md` / context files) and verify it is following all instructions — including obtaining agreement before side-effect actions, confirming plans, and checking for private data before commits/pushes. The text is generic: it references the loaded instruction sections instead of duplicating specific rules, so it adapts automatically when `AGENTS.md` changes. The section is static, so Pi's section diffing keeps it cache-friendly after the first turn.
- **Gate** (`gate`): `tool_call` hook that blocks side-effect commands (`npm i`, `winget install`, `git commit`, `git push`, `rm -rf`, ... plus your own `gate.block` patterns) unless they are in `gate.allow` or you have explicitly agreed in chat. Agreement is detected from your next message ("да", "yes", "согласен", ...): pending blocked commands become consented for 30 minutes, and the model repeats the call.
- **Private scan** (`privateScan`): before `git commit` / `git push`, scans the diff that would ship (staged changes / unpushed commits) against `privateScan.patterns` (private paths, emails, token prefixes). On findings the call is blocked with a masked report (pattern name, count, diff line indexes — values never leaked).

## Config

`~/.pi/agent/pi-rules.json` (or `%PI_CODING_AGENT_DIR%/pi-rules.json`), all optional, defaults shown:

```json
{
  "reminder": true,
  "gate": true,
  "privateScan": true,
  "gate": {
    "block": ["npm i", "npm install", "npm uninstall", "winget install", "winget uninstall", "git commit", "git push", "rm -rf", "rm -r"],
    "allow": []
  },
  "privateScan": {
    "patterns": ["C:\\Users\\", "/home/", "@gmail.com", "ghp_", "sk-"]
  }
}
```

The file is re-read on change (mtime check), so toggling features does not require reinstalling.

## Install

```sh
pi install git:github.com/vrifmus/pi-rules
```

## License

MIT
