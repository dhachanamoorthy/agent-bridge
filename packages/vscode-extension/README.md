# Agent Bridge for VS Code

Drive a coding agent running in this workspace from your phone. The extension starts a small server on
your own machine, bound to loopback or your private network (Tailscale), and serves a mobile chat app.
No relay, no account.

## Requirements

[Claude Code](https://code.claude.com/docs) installed and signed in (run `claude` once in a terminal).
Agent Bridge finds `claude` on your `PATH` or in the usual install locations; otherwise set
`agentBridge.claudeCodePath`. Claude Code runs with your own login and user settings, plus the workspace's `CLAUDE.md`. A repository's
own `.claude/settings.json` (its allow rules, hooks and MCP servers) is not loaded, so a cloned repo
cannot pre-approve commands.
To try the phone UI without it, enable `agentBridge.enableMockAgent` (a scripted demo agent).

**Other agents (ACP):** any agent that speaks the [Agent Client Protocol](https://agentclientprotocol.com)
on stdio can be added in your **user** settings (a workspace cannot add one):

```jsonc
"agentBridge.acpAgents": [
  { "id": "my-agent", "name": "My Agent", "command": "/path/to/agent", "args": ["--acp"] }
]
```

Check the agent's own docs for its ACP command. It runs in the workspace with your environment and
sign-in; Agent Bridge gives it no file or terminal access of its own, and every permission it asks for
waits for you on the phone.

## Use

1. Open a trusted folder and run **Agent Bridge: Start** (or click the status bar item).
2. Scan the QR code with your phone, or open the shown address and type the one-time code.
3. Chat. Permission requests from the agent wait for your answer on the phone.

**Agent Bridge: Revoke All Devices** disconnects every paired phone. Logs (secrets redacted) are in
**Agent Bridge: Open Logs**.

## Reaching your phone

- **Tailscale (recommended):** with Tailscale up, `agentBridge.bindAddress: auto` binds the Tailscale
  address. For HTTPS (and the offline app shell), run `tailscale serve` in front of the server and set
  `agentBridge.pairingUrl` to the `https://…ts.net` URL.
- **LAN:** `agentBridge.bindAddress: lan` works, but it is plain HTTP that anyone on the network can watch.
- `0.0.0.0` or a public address needs `agentBridge.allowAllInterfaces`. Do not expose the server to the
  internet.

Keep `agentBridge.port` fixed: a phone stays paired with the exact address it opened.

## Security

Agents never start in an untrusted workspace. Pairing codes are single-use and expire in five minutes;
device tokens are stored hashed in VS Code's SecretStorage and can be revoked at any time. Claude Code
runs in its manual permission mode: anything your own (user-level) Claude Code settings do not already allow is asked
on the phone, and Agent Bridge never auto-approves shell commands.
