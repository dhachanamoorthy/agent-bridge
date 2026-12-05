---
'@agent-bridge/vscode-extension': patch
---

Use Agent Bridge from anywhere without Tailscale: set `agentBridge.tunnel` to `cloudflare-quick`
(no account; `cloudflared` is downloaded on first use after you confirm, checked against a pinned
checksum) or to `ssh` (a reverse SSH tunnel to your own server, which gives a stable https URL). The
server stays on loopback and the QR code points to the tunnel's https URL. Behind a tunnel, failed
pairing attempts are now limited per client instead of for everyone at once.
