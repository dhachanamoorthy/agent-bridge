---
'@agent-bridge/vscode-extension': minor
---

Agent Client Protocol support: add any ACP agent in `agentBridge.acpAgents` (user settings). It runs in
your workspace, gets no file or terminal access from Agent Bridge, and every permission it asks for
waits for your answer on the phone.
