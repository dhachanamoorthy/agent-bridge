# Progress (hand-off between sessions — keep ≤ 60 lines)

Decisions: Preact + Vite PWA · MVP = mock + Claude Code adapters (ACP post-0.1) · MIT · headless CLI post-0.1.
Toolchain: pnpm 12, TypeScript 6.0 (TS 7.0 lacks the API dependency-cruiser needs), Biome 2, Vitest 5, zod 4,
Playwright 1.65. Post-0.1: headless CLI, generated codemap + check, skills, Open VSX.

## Status

- [x] **Phases 0–3** — scaffold + guardrails (ADRs 0001–0007); protocol v0 (`PROTOCOL_VERSION` 0.3.0);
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
- [x] **Phase 8 — ACP adapter.** `adapter-acp` (ADR 0009): `@agentclientprotocol/sdk` 2.12.1 pinned,
      ACP v1 over stdio, no client fs/terminal, permissions → phone, `session/cancel` interrupt; testkit on
      an in-process fake agent + real stdio integration test. Extension: `agentBridge.acpAgents`
      (machine scope), bundled `adapters/acp.mjs` (521 KB). See `packages/adapter-acp/AGENTS.md`.
- [ ] **0.1 release** — needs the owner: run the live test once, real publisher id + public repo, then
      `pnpm changeset version` and publish the pre-release.

## Next

0.1 pre-release (owner decisions above; it now also ships ACP). Then: try `acpAgents` against one real
ACP agent and note its command in the README, `diff` events from ACP diffs, headless CLI.

## Known issues / notes

- Contract decisions (Phase 2): a turn ends with `status` idle/error or `session.ended`; open messages/tool
  calls must be closed before it; `send` resolves on acceptance. User prompts are logged as `role: user`
  delta/done (`user-<n>`). `resume` is untestable until an agent-native resume id reaches the client.
- `sessions.list` deferred (4a): session ids live per device (rebuilt via `sync(0)`). `ping` (0.2.0): an
  older server's `unsupported` = alive. Enums (status, end reason, error code) are closed: new value = major.
- `permission.resolved` (protocol 0.3.0): adapters emit it on answer (`optionId`) or withdrawal, so every
  device and a reload show the outcome; cards also still close at turn end. `main.tsx`/`sw.ts` are E2E-only.
- E2E: WebKit may deliver a frame after close (harmless). Send/Stop share a node: a tap mid-switch stops.
- PWA deferrals: no optimistic user bubble (server echoes the prompt), no drawer "resume" (needs a resume
  id), no editor/selection preselect (needs host API). Plain-http Tailscale/LAN gets no offline shell.
- `markdown.test.ts` runs in jsdom (happy-dom breaks DOMPurify). Tests run the TS worker via `tsx`.
- Phase 6: server runs in the extension host; agents forked per session. Only root `.gitignore`s are read
  (`!` dropped → over-ignores); brace globs in `files.exclude` filter search, not reads. Not done: max
  session length, Open VSX. `publisher` is a placeholder; no `repository` until a public remote exists.
- ADR 0010: Claude Code loads only user settings; root CLAUDE.md files are appended to the system prompt.
- Phase 7: live test not yet run (no `claude` on the dev machine). Subagents/thinking not shown; models
  are CLI aliases; Windows needs `claude.exe`. CI installs the SDK's ~175 MB binary (unused by tests).
- `minimumReleaseAgeExclude` (pnpm-workspace): prune over time. Placeholder packages keep smoke tests.
- Phase 8: not yet run against a real third-party ACP agent. Not shown: thoughts, plans, modes, usage;
  edits are text summaries (`diffs: false`). No shell, so Windows `.cmd` shims need their interpreter.
  `.changeset/*.md` is excluded from Biome (it rewrote the front matter and broke `changeset version`).
- Deviations from architecture §5–6: adapters emit `AgentEvent`; `respond(requestId, optionId)`;
  `StartOptions` = `{cwd, model?, resumeId?}`; `hello` carries `token`; `response` frame + `ErrorCode`.
