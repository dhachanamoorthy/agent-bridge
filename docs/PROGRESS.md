# Progress (hand-off between sessions — keep ≤ 60 lines)

Decisions: Preact + Vite PWA · MVP = mock + Claude Code adapters (ACP post-0.1) · MIT · headless CLI post-0.1.
Toolchain: pnpm 12, TypeScript 6.0 (TS 7.0 lacks the API dependency-cruiser needs), Biome 2, Vitest 5, zod 4,
Playwright 1.65. Post-0.1: ACP adapter, headless CLI, generated codemap + check, skills, Open VSX.

## Status

- [x] **Phases 0–3** — scaffold + guardrails (ADRs 0001–0007); protocol v0 (`PROTOCOL_VERSION` 0.2.0);
      mock adapter + testkit; server + context. See each package's AGENTS.md.
- [x] **Phase 4 — PWA.** Transport, reducer, `Client`, renderers, drawer, model picker, markdown, cards,
      composer, context picker, SW offline shell, themes. 73 KB gz (`size` in CI). See `packages/pwa/AGENTS.md`.
- [x] **Phase 5 — E2E.** Playwright, iPhone/WebKit + Pixel/Chromium vs real server + child mock: pairing,
      chat, lossless reconnect, offline shell, axe AA. See `e2e/AGENTS.md`.
- [x] **Phase 6 — VS Code extension.** `Bridge` (start/stop, trust gate, agents, pairing, revoke), settings,
      SecretStorage devices, Tailscale/LAN bind, QR webview, status bar, log channel, editor-backed search +
      root `.gitignore`; esbuild → `out/`, vsce `.vsix` (322 KB); `pnpm test:vscode` in real VS Code + CI job.
      See `packages/vscode-extension/AGENTS.md`.
- [x] **Phase 7 — Claude Code adapter + 0.1 prep.** Agent SDK 0.3.332 (pinned), streaming input, partial
      messages, `canUseTool` → phone, manual permission mode; testkit on a fixture `query()` + opt-in live
      test; extension finds the user's `claude` (ADR 0008), mock opt-in; changesets; quickstart; .vsix
      748 KB with `--pre-release`. See `packages/adapter-claude-code/AGENTS.md`.
- [x] **Phase 4c — PWA polish.** Split `styles/` (tokens, motion), icons, settings sheet, toasts,
      keyboard shortcuts, connection banner + pull-to-reconnect, `diff` renderer, syntax highlighting
      (highlight.js 11.12, lazy chunk: 22.7 KB gz), restyled pairing webview. 107.7 KB gz total (budget 150).
- [ ] **0.1 release** — needs the owner: run the live test once, real publisher id + public repo, then
      `pnpm changeset version` and publish the pre-release.

## Next

Phase 8 — ACP adapter (`packages/adapter-acp`, generic Agent Client Protocol over stdio, passes the
testkit). 0.1 pre-release still waits on the owner decisions above.

## Known issues / notes

- Contract decisions (Phase 2): a turn ends with `status` idle/error or `session.ended`; open messages/tool
  calls must be closed before it; `send` resolves on acceptance. User prompts are logged as `role: user`
  delta/done (`user-<n>`). `resume` is untestable until an agent-native resume id reaches the client.
- `sessions.list` deferred (4a): session ids live per device (rebuilt via `sync(0)`). `ping` (0.2.0): an
  older server's `unsupported` = alive. Enums (status, end reason, error code) are closed: new value = major.
- No permission-resolved event: cards close on local answer, turn end or `not_found`; other devices see an
  answer at turn end; after a reload the chosen option is not shown. `main.tsx`/`sw.ts` are E2E-only.
- E2E: WebKit can deliver a frame after its socket closed (replay resends it; harmless). Preact reuses
  the Send node as Stop, so a tap mid-transition interrupts (minor; distinct keys would fix).
- 4b deferrals: no optimistic user bubble (draft kept until
  `prompt.send` is accepted; the server echoes the prompt); no "resume" in the drawer (needs a resume id);
  no current-editor/selection or AGENTS.md preselect in the picker (needs host API, Phase 6). SW needs a
  secure context: plain-http Tailscale/LAN gets no offline shell (Tailscale Serve https does).
- happy-dom breaks DOMPurify (NodeIterator); `markdown.test.ts` runs in jsdom (dev dep). Server tests and
  E2E run the TS worker via `tsx`; the extension ships the bundled `worker.mjs`.
- Pairing: HTTP `POST /api/pair {code, deviceName}` → `{deviceId, token, protocolVersion}`.
- Phase 6: the server runs in the extension host, not a child process (architecture §9 step 1); agents are
  still forked per session. Only root `.gitignore`s are read (no nested ones, `!` dropped → over-ignores);
  `files.exclude` globs with braces filter search but not reads. Not done: active-editor/selection chips
  (needs a protocol command), max session length, Open VSX. `publisher` `agent-bridge` is a placeholder;
  no `repository` until a public remote exists.
- Phase 7: live test not yet run (spends tokens; no `claude` on the dev machine). Subagent output and
  thinking are not shown; model list is CLI aliases (no `supportedModels()` without a running CLI);
  Windows accepts only `claude.exe` (npm's `.cmd` shim needs a shell). CI installs the SDK's ~175 MB
  linux binary as an optional dep (unused by tests).
- `minimumReleaseAgeExclude` (pnpm-workspace): prune over time. Placeholder packages keep smoke tests.
- Deviations from architecture §5–6: adapters emit `AgentEvent`; `respond(requestId, optionId)`;
  `StartOptions` = `{cwd, model?, resumeId?}`; `hello` carries `token`; `response` frame + `ErrorCode`.
