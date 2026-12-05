# 0011. Opt-in public access through a user-run tunnel

Status: Accepted · 2026-12-05 · Amends 0007 (private-network only); consistent with 0004 (no relay)

## Decision

A machine-scoped setting, `agentBridge.tunnel`, can make the bridge reachable from the internet
without Tailscale. It accepts:

- `cloudflare-quick`: the extension runs `cloudflared tunnel --url http://127.0.0.1:<port>`. This
  gives a random `https://*.trycloudflare.com` URL and needs no account.
- `ssh`: the extension runs `ssh -N -R 127.0.0.1:<remotePort>:127.0.0.1:<port> <destination>` to a
  server the user controls. On that server, a reverse proxy such as Caddy serves a fixed https URL.

When a tunnel is on:

- The server binds loopback only, so hard rule 6 still holds.
- The tunnel URL becomes the pairing URL, and the server learns its host name at runtime.
- Rate limiting keys on the client address the proxy reports (`CF-Connecting-IP`, otherwise the
  rightmost `X-Forwarded-For` entry), and only for loopback peers.
- The extension supervises the tunnel process and restarts it with backoff.

The project still runs no cloud service. The user picks Cloudflare or their own server.

`cloudflared` is not bundled in the VSIX. If it is not installed (configured path, `PATH`, common
install folders), the extension offers to download it on first use:

- The release comes from Cloudflare's GitHub releases.
- The version and the per-platform SHA-256 of each asset are pinned in `cloudflared-download.ts`.
  The digest is GitHub's asset digest: for the macOS `.tgz` assets, the checksums in the release
  notes are those of the binary inside.
- A mismatch is discarded.
- The binary is stored per version in the extension's global storage, and older versions are
  removed.

Bundling it would add 20–55 MB per platform to every install, require per-platform VSIX packages,
and tie `cloudflared` security fixes to extension releases.

## Why

Tailscale needs a third-party login on every device, which not every user wants. The bridge
already had all it needs to sit behind an https proxy (Host and Origin checks, a `pairingUrl`,
`wss` derived from the page URL). Doing the tunnel by hand was fiddly, and the rate limiter counted
every request as `127.0.0.1`, which let one stranger lock pairing for everyone.

## Consequences

- Anyone on the internet can open the URL and try to pair. They are stopped by:
  - single-use pairing codes with about 40 bits of entropy that expire in 5 minutes,
  - per-client failure limits,
  - 256-bit revocable device tokens.
- A leaked token is remote code execution from anywhere, not only from the local network.
- With a Cloudflare quick tunnel:
  - Cloudflare terminates TLS and can see the traffic.
  - The URL changes on every start, so phones pair again each time.
- With `ssh` plus the user's own reverse proxy, TLS ends on a machine the user controls, and the URL
  is stable.
- Updating `cloudflared` means bumping the version and digests in a release. With
  `--no-autoupdate`, a downloaded copy never replaces itself.
- `ssh` runs with `BatchMode=yes`. Host keys must already be known, because the extension never
  accepts a new host key on the user's behalf.
