# packages/vscode-extension — thin VS Code host

Wires VS Code to `server` + `context`; owns no agent logic. Pure logic sits in `src/*.ts` (vitest, no
`vscode` import); everything that touches the `vscode` API is in `src/vscode/` (covered by the in-editor
suite, excluded from coverage).

| File                          | Holds                                                                              |
| ----------------------------- | ---------------------------------------------------------------------------------- |
| `src/bridge.ts`               | `Bridge`: serialized start/stop, trust/folder/agent checks, pairing, revoke, state |
| `src/settings.ts`             | `readSettings` — validated `agentBridge.*` (contributed in package.json)           |
| `src/network.ts`              | Tailscale/LAN detection, `chooseBind`, `phoneBaseUrl`, `pairingLink` (`#pair=`)    |
| `src/device-store.ts`         | Device records (token hashes) ⇄ SecretStorage, ordered writes                      |
| `src/agents.ts`               | Bundled adapter specs (`dist/adapters/*.mjs`), `allowedAgents`/`defaultAgent`      |
| `src/claude-cli.ts`           | `findClaudeExecutable`: setting, then PATH, then install locations (ADR 0008)      |
| `src/context.ts`              | `createWorkspaceContextService`: editor file list for search, fs service for reads |
| `src/status.ts`               | Status bar model per state                                                         |
| `src/pairing-view.ts`         | Webview HTML (nonce CSP, escaped) + `parseWebviewMessage`                          |
| `src/vscode/extension.ts`     | `activate`: commands, status bar, log channel, config/trust listeners              |
| `src/vscode/pairing-panel.ts` | The QR webview (`qrcode` → inline SVG)                                             |
| `src/vscode/workspace.ts`     | Roots, `findFiles` + `files.exclude`/`search.exclude`, root `.gitignore`s          |

## Build, test, package

- `pnpm --filter @agent-bridge/vscode-extension build` (PWA built first) → `out/`: generated manifest
  (name `agent-bridge`), `dist/extension.cjs` (vscode external), `dist/worker.mjs` (server's child
  worker), `dist/adapters/{claude-code,mock}.mjs`, `dist/pwa/`. Everything is bundled; the .vsix has
  no node_modules.
- `pnpm test:vscode` (root) runs `test/*.test.ts` (mocha, bdd) inside a downloaded VS Code against `out/`
  with `test/fixture/workspace` (port 0, loopback). Linux CI uses `xvfb-run`. `.vscode-test/` is the cache.
- `pnpm package:vsix` (root) → `packages/vscode-extension/agent-bridge.vsix`; add `-- --pre-release`
  for the Marketplace pre-release channel (versions 0.1.x come from `pnpm changeset version`).

## Rules

- The server runs **in the extension host**; each agent session is a forked `worker.mjs` (hard rule 9).
  Inside VS Code the fork sets `ELECTRON_RUN_AS_NODE=1`, or Electron would start an editor.
- Claude Code is offered only when its CLI is found (the SDK's own binary is not bundled); the mock only
  with `agentBridge.enableMockAgent` (the test fixture turns it on). No agent ⇒ Start shows why.
- `agentBridge.acpAgents` is `machine` scope (a workspace must not be able to add a command to run);
  each entry loads `dist/adapters/acp.mjs` with its options. Ids `claude-code`/`mock` are reserved.
- Workers get the server's minimal env; only `inheritEnv` entries (ACP) get the host's whole env, so a
  user's agent finds its keys. ACP entries also get a 75 s `startTimeoutMs` (first `npx` download).
- Network settings (`bindAddress`, `allowAllInterfaces`, `hostnames`, `pairingUrl`) and command settings
  are `machine` scope: a workspace must not open the network or choose what runs (test enforces).
- Agents never start in an untrusted workspace (`Bridge.start` refuses; manifest declares limited support).
- Port is fixed by default (7420): the PWA's token is stored per origin, so a new port means re-pairing.
- `auto` binds Tailscale if present, else loopback — never plain LAN without an explicit `lan`.
- New contributed setting ⇒ add it to `Settings`/`readSettings` and its test.
