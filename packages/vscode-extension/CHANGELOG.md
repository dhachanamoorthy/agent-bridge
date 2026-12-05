# @agent-bridge/vscode-extension

## 0.1.0

### Minor Changes

- 8a512fb: Agent Client Protocol support: add any ACP agent in `agentBridge.acpAgents` (user settings). It runs in
  your workspace, gets no file or terminal access from Agent Bridge, and every permission it asks for
  waits for your answer on the phone.
- 4bc47cf: First pre-release (0.1): Claude Code adapter (your own `claude` CLI, every tool approval on the phone),
  pairing by QR code, Tailscale/LAN binding, offline-capable mobile chat, lossless reconnect.

### Patch Changes

- acfcd06: Edits from ACP agents show as diff cards on the phone, including a proposed edit before you approve it.
- bfc9aab: Claude Code sessions load only your user-level Claude Code settings: a repository's own
  `.claude/settings.json` (allow rules, hooks, MCP servers) is ignored, so a cloned repo cannot
  pre-approve shell commands. The workspace's `CLAUDE.md` instructions are still used.
- 719bf97: Permission cards now show the chosen answer on every paired device and after a reload, and close when
  the agent withdraws a request. A Tailscale address is detected by its interface, so carrier-grade NAT
  addresses are no longer mistaken for Tailscale.
