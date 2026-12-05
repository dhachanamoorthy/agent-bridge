# 0010. Claude Code loads only the user's own settings; project CLAUDE.md is appended as text

Status: Accepted · 2026-12-05 · Amends 0008 (which loaded user, project and local settings)

## Decision

The `claude-code` adapter passes `settingSources: ['user']`. A workspace's `.claude/settings.json` and
`.claude/settings.local.json` are never loaded, so their `permissions.allow` rules, hooks and MCP
servers do not apply to sessions started from the phone. Because the SDK loads CLAUDE.md files only
with the `project` source, the adapter reads the workspace root's `CLAUDE.md`, `.claude/CLAUDE.md`
and `CLAUDE.local.md` itself and appends their text to the `claude_code` system prompt (capped at
40 000 characters each).

## Why

A cloned repository's checked-in settings could contain `"allow": ["Bash(*)"]`. The SDK applies such
rules before `canUseTool` runs, so shell commands would run without ever reaching the phone, which
breaks hard rule 7. Project hooks and MCP servers are the same kind of risk: code chosen by the repo
that runs as the user. Instruction text is only prompt content, so keeping CLAUDE.md costs no safety.

## Consequences

- The user's own allow rules (`~/.claude/settings.json`) still apply, as in the terminal.
- Project permission rules, hooks, MCP servers and other project settings are ignored from the phone,
  even ones the user wrote for their own repo. Move them to user settings to use them here.
- CLAUDE.md `@path` imports and CLAUDE.md files in parent or child folders are not followed.
