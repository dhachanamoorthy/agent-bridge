# Agent Bridge for VS Code

Drive a coding agent running in this workspace from your phone. The extension starts a small server on
your own machine, bound to loopback or your private network (Tailscale), and serves a mobile chat app.
No relay, no account.

- [1. Requirements](#1-requirements)
- [2. Install the extension](#2-install-the-extension)
- [3. Set up an agent](#3-set-up-an-agent)
- [4. Let your phone reach the machine](#4-let-your-phone-reach-the-machine)
- [5. Start and pair](#5-start-and-pair)
- [6. Everyday use](#6-everyday-use)
- [Settings reference](#settings-reference)
- [Troubleshooting](#troubleshooting)
- [Security](#security)

## 1. Requirements

| What      | Notes                                                                                                                           |
| --------- | ------------------------------------------------------------------------------------------------------------------------------- |
| VS Code   | 1.146 or newer, desktop. The workspace must be a local folder (no virtual workspaces).                                          |
| An agent  | [Claude Code](https://code.claude.com/docs), any [ACP](https://agentclientprotocol.com) agent, or the built-in mock for a demo. |
| A phone   | Any modern mobile browser (Safari on iOS, Chrome on Android).                                                                   |
| A network | [Tailscale](https://tailscale.com) on both computer and phone (recommended), or the same LAN.                                   |

## 2. Install the extension

**From a `.vsix` file** (0.1 pre-release):

1. Download `agent-bridge-<version>.vsix` from the repository's
   [Releases page](https://github.com/dhachanamoorthy/agent-bridge/releases).
   Each release also has a `.sha256` file to check the download (`sha256sum -c` or `shasum -a 256 -c`).
2. In VS Code, open the Command Palette (`Cmd+Shift+P` / `Ctrl+Shift+P`).
3. Run **Extensions: Install from VSIX…** and pick the downloaded file.
4. Reload if VS Code asks. An **Agent Bridge** item appears in the status bar.

**Build the `.vsix` yourself** (from a clone of the repository; needs Node 22+ and pnpm 10+):

```sh
pnpm install
pnpm package:vsix
# → packages/vscode-extension/agent-bridge.vsix
```

## 3. Set up an agent

Agent Bridge does not bundle an agent; it drives one that is already installed and signed in on this
machine. You need at least one of the following.

### Claude Code (default)

1. Install Claude Code by following [its docs](https://code.claude.com/docs).
2. Run `claude` once in a terminal and sign in.
3. That's it. Agent Bridge looks for `claude` in this order:
   - the `agentBridge.claudeCodePath` setting, if set (then nothing else is tried);
   - every directory on the extension host's `PATH`;
   - the usual install locations: `~/.local/bin/claude`, `~/.claude/local/claude`,
     `/opt/homebrew/bin/claude`, `/usr/local/bin/claude`, `/usr/bin/claude`
     (Windows: `%USERPROFILE%\.local\bin\claude.exe`, `%USERPROFILE%\.claude\local\claude.exe`).

If VS Code was launched from the Dock or a desktop shortcut it may not see your shell's `PATH`. If
Start says the CLI was not found, run `which claude` (or `where claude.exe`) in a terminal and put that
path in your **user** settings:

```jsonc
"agentBridge.claudeCodePath": "/Users/you/.local/bin/claude"
```

On Windows only `claude.exe` works; npm's `claude.cmd` shim cannot be started without a shell.

**What Claude Code sees.** It runs with your own login and your **user-level** Claude Code settings, plus
the workspace's `CLAUDE.md`. A repository's own `.claude/settings.json` (its allow rules, hooks and MCP
servers) is **not** loaded, so a cloned repo cannot pre-approve commands. Claude Code runs in manual
permission mode: anything your user settings do not already allow is asked on the phone.

### Other agents (ACP)

Any agent that speaks the Agent Client Protocol on stdio can be added. Open **Preferences: Open User
Settings (JSON)** and add an entry (workspace settings cannot add agents, on purpose):

```jsonc
"agentBridge.acpAgents": [
  {
    "id": "my-agent",              // lowercase letters, digits, . _ -; not "claude-code" or "mock"
    "name": "My Agent",            // shown on the phone
    "command": "/path/to/agent",   // executable, run directly (no shell)
    "args": ["--acp"],
    "env": { "MY_AGENT_LOG": "1" } // optional extra environment variables
  }
]
```

Check the agent's own docs for its ACP command. It runs in the workspace with your environment and
sign-in. Agent Bridge gives it no file or terminal access of its own, and every permission it asks for
waits for you on the phone. The first start may take up to 75 seconds (e.g. an `npx` download).

### Mock agent (no setup)

To try the phone UI without any real agent, set `"agentBridge.enableMockAgent": true`. It plays a
scripted conversation and touches nothing.

### Choosing which agents are offered

- `agentBridge.allowedAgents` — limit the list, e.g. `["claude-code"]`. Empty means every available agent.
- `agentBridge.defaultAgent` — which one the phone offers first; or run **Agent Bridge: Choose Default Agent**.

## 4. Let your phone reach the machine

The server listens on port **7420** by default. Pick one of these setups.

### Option A — Tailscale (recommended)

Tailscale puts your computer and phone on a private, encrypted network. Nothing is exposed to the
internet or to other people on your Wi-Fi.

1. Install Tailscale on the computer and on the phone, and sign in to the same tailnet on both.
2. Make sure Tailscale is connected on both.
3. Leave `agentBridge.bindAddress` at `auto`. On Start, Agent Bridge binds the Tailscale address
   (`100.x.y.z`) and the QR code points to `http://100.x.y.z:7420`.

If Tailscale is not up when you press Start, `auto` falls back to loopback and the pairing page warns
that only this computer can open the address. Connect Tailscale, then **Agent Bridge: Stop** and
**Start** again.

### Option A+ — Tailscale with HTTPS (`tailscale serve`)

Plain `http://100.x…` works, but browsers only install the offline app shell (and allow "Add to Home
Screen" as a proper app) over HTTPS. `tailscale serve` gives you a real certificate:

1. In the Tailscale admin console, enable **MagicDNS** and **HTTPS certificates** for your tailnet.
2. Bind the server to loopback, since `tailscale serve` forwards to `127.0.0.1`. In user settings:

   ```jsonc
   "agentBridge.bindAddress": "loopback",
   "agentBridge.pairingUrl": "https://my-box.my-tailnet.ts.net"
   ```

3. In a terminal: `tailscale serve --bg 7420`. It prints the `https://…ts.net` URL; use that exact
   URL (no trailing path) as `pairingUrl`.
4. Start Agent Bridge. The QR code now points to the HTTPS URL. The `pairingUrl` host name is
   accepted automatically; add any other names you use (e.g. the short MagicDNS name) to
   `agentBridge.hostnames`.

`tailscale serve status` shows what is being served; `tailscale serve --https=443 off` stops it.

### Option B — Same Wi-Fi / LAN

Set `"agentBridge.bindAddress": "lan"`. It works without extra software, but it is **plain HTTP**:
anyone on that network can watch the traffic, including your code and pairing token. Use it only on a
network you trust.

### Option C — From anywhere, without Tailscale (public tunnel)

`agentBridge.tunnel` gives the bridge a public **https** URL. The server itself stays on loopback,
and Agent Bridge runs and supervises the tunnel process for you. The QR code points to the tunnel
URL. Because the connection is HTTPS, the phone can also install the app and use it offline.

> **Anyone on the internet can open this URL and try to pair.** Only devices you pair get in:
> pairing codes work once and expire in five minutes, failed attempts are rate-limited per client,
> and device tokens can be revoked. Still, a leaked token gives control of this machine from
> anywhere. Revoke devices you no longer use, and turn the tunnel off when you don't need it.

#### C1 — Cloudflare quick tunnel (no account)

1. In user settings:

   ```jsonc
   "agentBridge.tunnel": "cloudflare-quick"
   ```

2. Start Agent Bridge. If `cloudflared` is not installed, Agent Bridge offers to download it once:
   - It fetches a pinned release from Cloudflare's GitHub releases (20–55 MB).
   - It checks the file against a SHA-256 checksum built into the extension and discards it on any
     mismatch.
   - It keeps the file in the extension's storage folder.

   An installed `cloudflared` is used instead, whether on `PATH` (e.g. `brew install cloudflared`)
   or set with `agentBridge.cloudflaredPath`.
3. After a few seconds the pairing panel shows a `https://<random-words>.trycloudflare.com` address.

Limits:

- **The address changes every time Agent Bridge starts**, so phones must pair again after each
  restart.
- Cloudflare terminates TLS, which means it can see the traffic.
- Quick tunnels are meant for testing and come with no uptime guarantee.

#### C2 — SSH tunnel to your own server (stable URL)

You rent a small Linux server (a VPS, about $5/month) with a domain name. Your computer opens an
outgoing SSH connection to it, so you don't need to open any ports at home. On the server,
[Caddy](https://caddyserver.com) serves `https://bridge.example.com` with a free certificate and
forwards to the tunnel.

```
phone ──https──▶ VPS: Caddy :443 ──▶ 127.0.0.1:7420 (VPS) ══ssh -R══▶ 127.0.0.1:7420 (your computer)
```

One-time server setup:

1. Create a VPS (any provider, Ubuntu/Debian) and point a DNS `A` record such as
   `bridge.example.com` at its IP. Your own domain works, and so does a free DuckDNS name.
2. Log in with an SSH key from this computer once: `ssh me@bridge.example.com`. This records the
   host key, which Agent Bridge never accepts for you. Password-only logins do not work.
3. Install Caddy (`sudo apt install caddy`) and set `/etc/caddy/Caddyfile` to:

   ```
   bridge.example.com {
       reverse_proxy 127.0.0.1:7420
   }
   ```

   Then run `sudo systemctl reload caddy`.
4. Firewall: allow only 22, 80 and 443 (for example `sudo ufw allow OpenSSH`,
   `sudo ufw allow 80,443/tcp`, `sudo ufw enable`). Port 7420 stays closed. The tunnel listens on
   the server's loopback, so `GatewayPorts` is not needed. `AllowTcpForwarding` must stay on, which
   is the default.

Then, in user settings on your computer:

```jsonc
"agentBridge.tunnel": "ssh",
"agentBridge.sshTunnel": {
  "destination": "me@bridge.example.com",
  "publicUrl": "https://bridge.example.com",
  "remotePort": 7420,              // the port in the Caddyfile
  "identityFile": "~/.ssh/id_ed25519", // optional
  "sshArgs": ["-p", "22"]          // optional extra ssh options
}
```

Start Agent Bridge. Once SSH reports the forward is up, the QR code points to
`https://bridge.example.com`. The address never changes, so phones stay paired across restarts.
If the connection drops, Agent Bridge reconnects with backoff.

### Other values

- `loopback` — this computer only (useful for testing in a desktop browser).
- An explicit IP address of this machine, e.g. `"192.168.1.20"`.
- `0.0.0.0` or a public address is refused unless `agentBridge.allowAllInterfaces` is `true`. Do not
  expose the server to the internet directly. Use a tunnel (Option C), which keeps it on loopback.

**Keep the port fixed.** A phone stays paired with the exact address (host + port) it opened; a new
port, or switching between `http://100.x…` and the `https://…ts.net` URL, means pairing again.

## 5. Start and pair

1. Open a folder in VS Code. If VS Code asks whether you trust the authors, choose **Trust** —
   Agent Bridge never starts agents in an untrusted (Restricted Mode) workspace.
2. Run **Agent Bridge: Start**, or click **Agent Bridge** in the status bar.
3. The pairing panel opens with a QR code, the address, and a one-time code.
4. On the phone, either:
   - scan the QR code with the camera and open the link, **or**
   - open the shown address in the browser and type the code.
5. The phone is paired and shows the chat. The status bar now reads e.g. **1 device**.

Pairing codes work once and expire after five minutes; press **New code** for another. To pair a
second phone or tablet later, click the status bar item (or run **Agent Bridge: Pair a Device (Show QR)**).

**Tip:** add the page to your home screen (Safari: Share → Add to Home Screen; Chrome: ⋮ → Add to Home
screen) so it opens like an app.

## 6. Everyday use

- **Chat.** Pick an agent, type a prompt, and follow the streamed reply, tool calls and diffs.
- **Permissions.** When the agent wants to run a command or edit a file without a matching allow rule,
  it pauses and the phone shows the request. Nothing happens until you answer. Shell commands are never
  auto-approved by Agent Bridge.
- **Context.** Attach workspace files from the phone. The phone sends only the path; the computer reads
  the file and refuses anything outside the workspace or matched by `.gitignore` / `files.exclude`.
- **Reconnects.** Lock the phone or lose the network and it catches up when it reconnects; the agent
  keeps running on the computer.
- **Start automatically.** Set `"agentBridge.autoStart": true` to start the server whenever a trusted
  workspace opens, so paired phones can reconnect without you touching the computer.

### Commands

| Command                                   | What it does                                        |
| ----------------------------------------- | --------------------------------------------------- |
| **Agent Bridge: Start**                   | Start the server and the agents for this workspace. |
| **Agent Bridge: Stop**                    | Stop the server; running agent sessions end.        |
| **Agent Bridge: Pair a Device (Show QR)** | Open the pairing panel with a fresh one-time code.  |
| **Agent Bridge: Revoke All Devices**      | Disconnect and forget every paired phone.           |
| **Agent Bridge: Choose Default Agent**    | Set the agent the phone offers first.               |
| **Agent Bridge: Open Logs**               | Show the log (secrets are always redacted).         |

## Settings reference

Settings marked _machine_ can only be set in your user settings; a workspace cannot change them.

| Setting                          | Default | Description                                                                                                               |
| -------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------- |
| `agentBridge.port`               | `7420`  | Server port. Keep it fixed (phones pair per address). `0` = random each start.                                            |
| `agentBridge.bindAddress`        | `auto`  | _machine_. `auto`, `loopback`, `tailscale`, `lan`, or an IP address.                                                      |
| `agentBridge.allowAllInterfaces` | `false` | _machine_. Allow `0.0.0.0` or a public address.                                                                           |
| `agentBridge.hostnames`          | `[]`    | _machine_. Extra host names the server answers to (e.g. MagicDNS names).                                                  |
| `agentBridge.pairingUrl`         | `""`    | _machine_. URL the phone opens instead of the bound address (`tailscale serve`).                                          |
| `agentBridge.tunnel`             | `off`   | _machine_. `off`, `cloudflare-quick` or `ssh` (see [Option C](#option-c--from-anywhere-without-tailscale-public-tunnel)). |
| `agentBridge.cloudflaredPath`    | `""`    | _machine_. Path to `cloudflared`. Empty = `PATH`, install folders, else offer a download.                                 |
| `agentBridge.sshTunnel`          | `{}`    | _machine_. `destination`, `publicUrl`, `remotePort`, `identityFile`, `sshArgs`.                                           |
| `agentBridge.defaultAgent`       | `""`    | Agent offered first on the phone.                                                                                         |
| `agentBridge.allowedAgents`      | `[]`    | Agents to enable (`claude-code`, `mock`, or an ACP id). Empty = all available.                                            |
| `agentBridge.claudeCodePath`     | `""`    | _machine_. Path to `claude`. Empty = search `PATH`, then install locations.                                               |
| `agentBridge.acpAgents`          | `[]`    | _machine_. ACP agents to offer (see [Other agents](#other-agents-acp)).                                                   |
| `agentBridge.enableMockAgent`    | `false` | Offer the scripted mock agent.                                                                                            |
| `agentBridge.autoStart`          | `false` | Start when a trusted workspace opens.                                                                                     |
| `agentBridge.logLevel`           | `info`  | `debug`, `info`, `warn` or `error`.                                                                                       |

## Troubleshooting

Start with **Agent Bridge: Open Logs**; set `agentBridge.logLevel` to `debug` for more detail.

| Message or symptom                                           | Fix                                                                                                                                |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| _does not run agents in an untrusted workspace_              | Run **Workspaces: Manage Workspace Trust** and trust the folder.                                                                   |
| _Open a folder or workspace first._                          | Open a folder (**File → Open Folder…**), then Start.                                                                               |
| _Claude Code CLI (`claude`) not found_                       | Install and sign in to Claude Code, or set `agentBridge.claudeCodePath` (see [Claude Code](#claude-code-default)).                 |
| _agentBridge.claudeCodePath (…) is not an executable file._  | Fix the path; on Windows point it at `claude.exe`.                                                                                 |
| _No agents are enabled._                                     | Clear or fix `agentBridge.allowedAgents`, or set up an agent (section 3).                                                          |
| _No agent could be loaded._                                  | The log names the agent that failed and why.                                                                                       |
| _No Tailscale address found._                                | Connect Tailscale on this computer, or use `auto` / `lan`.                                                                         |
| _Port 7420 is in use._                                       | Stop the other process (another VS Code window may be running Agent Bridge) or change `agentBridge.port`.                          |
| _Cannot bind … no such address on this machine._             | The IP in `bindAddress` is not on this computer; use `auto` or a current address.                                                  |
| Pairing panel says the address only works on this computer   | You are bound to loopback. Connect Tailscale and restart, or set `pairingUrl` if you use `tailscale serve`.                        |
| Phone cannot open the page                                   | Check Tailscale is connected **on the phone** too, and that a firewall allows port 7420 on the Tailscale/LAN interface.            |
| `tailscale serve` URL shows an error                         | Use `bindAddress: loopback` (serve forwards to 127.0.0.1), and make sure the port in `tailscale serve` matches `agentBridge.port`. |
| Phone asks to pair again                                     | The address changed (port, IP, or HTTP ↔ HTTPS), or devices were revoked. Pair again.                                              |
| _…needs cloudflared. Allow the download…_                    | You cancelled the download. Start again and choose **Download**, or install `cloudflared` yourself.                                |
| _Could not download cloudflared_ / _pinned checksum_         | Check the network (a proxy may block GitHub). Or install `cloudflared` yourself and set `agentBridge.cloudflaredPath`.             |
| _`…` is not an executable file._                             | Fix `agentBridge.cloudflaredPath`, or clear it to use `PATH` or the download.                                                      |
| _Could not open the tunnel: … Host key verification failed_  | Run `ssh <destination>` once in a terminal and accept the host key.                                                                |
| _Could not open the tunnel: … Permission denied_             | Use key-based login (`ssh-copy-id`) or set `sshTunnel.identityFile`; password prompts are not supported.                           |
| _Could not open the tunnel: … remote port forwarding failed_ | `remotePort` is busy on the server (an old session?). Wait a minute, or pick another port in both settings and the Caddyfile.      |
| _agentBridge.tunnel needs a loopback bind_                   | Set `agentBridge.bindAddress` to `auto` or `loopback`.                                                                             |
| Tunnel URL shows a Caddy/502 error                           | The tunnel is down: check the Agent Bridge log, and that `remotePort` matches the Caddyfile.                                       |
| Code rejected                                                | Codes work once and expire after five minutes. Press **New code**.                                                                 |

## Security

Agents never start in an untrusted workspace. Pairing codes are single-use and expire in five minutes;
device tokens are stored hashed in VS Code's SecretStorage and can be revoked at any time with
**Agent Bridge: Revoke All Devices**. Network and command settings are machine-scoped, so a
repository's `.vscode/settings.json` cannot open the network or choose what runs. Claude Code runs in
its manual permission mode: anything your own (user-level) Claude Code settings do not already allow is
asked on the phone, and Agent Bridge never auto-approves shell commands.
