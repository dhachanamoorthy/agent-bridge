---
'@agent-bridge/vscode-extension': patch
---

Permission cards now show the chosen answer on every paired device and after a reload, and close when
the agent withdraws a request. A Tailscale address is detected by its interface, so carrier-grade NAT
addresses are no longer mistaken for Tailscale.
