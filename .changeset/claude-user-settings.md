---
'@agent-bridge/vscode-extension': patch
---

Claude Code sessions load only your user-level Claude Code settings: a repository's own
`.claude/settings.json` (allow rules, hooks, MCP servers) is ignored, so a cloned repo cannot
pre-approve shell commands. The workspace's `CLAUDE.md` instructions are still used.
