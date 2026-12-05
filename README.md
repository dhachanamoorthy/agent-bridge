# Agent Bridge

Drive coding agents from your phone while they run on your own machine inside VS Code — no relay, no
vendor login, any agent via adapters. **Status: 0.1 pre-release** (see `docs/PROGRESS.md`).

## Quickstart

1. Install [Claude Code](https://code.claude.com/docs) and sign in once in a terminal (`claude`).
2. Install the extension: download the `.vsix` from
   [Releases](https://github.com/dhachanamoorthy/agent-bridge/releases) (or build it with
   `pnpm package:vsix`), then run **Extensions: Install from VSIX…**.
3. Open a trusted folder, run **Agent Bridge: Start**, and scan the QR code with your phone. For your
   phone to reach the machine, use Tailscale (recommended). Full setup guide, settings and troubleshooting:
   [packages/vscode-extension/README.md](packages/vscode-extension/README.md).
4. Chat. Every tool Claude Code wants to use without a matching allow rule in your user-level Claude Code settings
   asks on the phone first; shell commands are never auto-approved by Agent Bridge.

No Claude Code yet? Set `agentBridge.enableMockAgent` to try the phone UI with a scripted agent.
Other agents that speak ACP can be added with `agentBridge.acpAgents` (see the extension README).

## Develop

- Design: `docs/architecture.md` · Rules for contributors and agents: `AGENTS.md`
- `pnpm install && pnpm check` · releases: `pnpm changeset` (see `.changeset/README.md`)

License: MIT
