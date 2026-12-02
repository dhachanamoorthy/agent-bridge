# Progress (hand-off between sessions — keep ≤ 60 lines)

Decisions: Preact + Vite PWA · MVP = mock + Claude Code adapters (ACP post-0.1) · MIT · headless CLI post-0.1.
Toolchain: pnpm 12, TypeScript 6.0 (TS 7.0 lacks the API dependency-cruiser needs), Biome 2, Vitest 5, zod 4.

## Status

- [x] **Phase 0 — Scaffold + guardrails.** Workspace, biome, depcruise, knip, vitest + coverage, lefthook, CI,
      AGENTS.md, ADRs 0001–0007.
- [x] **Phase 1 — Protocol v0** (`PROTOCOL_VERSION` 0.2.0; 4a added `ping`). zod 4 schemas, 9 events, 9 commands,
      tolerant parsers, adapter interfaces, JSON Schema snapshot. See `packages/protocol/AGENTS.md`.
- [x] **Phase 2 — Mock adapter + testkit.** `runAdapterContract`, `validateStream`, mock DSL + scenarios
      (`hello, slow-stream, tool-heavy, permission-storm, hang, error, crash`). See `packages/adapter-testkit/AGENTS.md`.
- [x] **Phase 3 — Server + context.** `startServer` (bind/Host/Origin rules, pairing, revoke, rate limit, heartbeat),
      `SessionManager` + `EventLog` (ring + JSONL), `loadChildAdapter`, `createFsContextService`, redacting
      logger, static PWA + CSP. See the packages' AGENTS.md.
- [x] **Phase 4a — PWA core.** Transport (backoff, `ping`, `wake()`), pure idempotent reducer, `Client`,
      renderer registry + fallback, `controlsFor`, pairing. See `packages/pwa/AGENTS.md`.
- [x] **Phase 4b — PWA UI.** Header (connection + Retry), drawer (history, new chat, rename, remove, theme),
      model picker (`modelSwitch`), streaming markdown (marked + DOMPurify, copy buttons), tool/permission
      cards, composer (drafts, chips, Ctrl/⌘+Enter), context picker (`files.search`, recents, `path:a-b`),
      autoscroll + jump, SR announcer, SW offline shell + manifest + icons, light/dark/system. 73 KB gz;
      `size` script + CI build/size step.
- [ ] **Phase 5 — E2E** (Sonnet): Playwright (iPhone/Pixel, Chromium + WebKit) vs server + mock; reconnect
      spec must show zero lost/duplicate events; axe checks. Add CI job.
- [ ] **Phase 6 — VS Code extension** (Opus): commands, status bar, settings, SecretStorage, trust gate,
      vscode-backed context, Tailscale/LAN detection, QR webview; esbuild + vsce; `@vscode/test-cli` tests.
- [ ] **Phase 7 — Claude Code adapter + 0.1** (Opus): check current Agent SDK docs first; fixture-based
      testkit run + opt-in live test (`AB_LIVE=1`); changesets, README quickstart, Marketplace pre-release.

Post-0.1: ACP adapter, headless CLI, generated codemap + check, skills, Open VSX, diff viewer.

## Next

Phase 5. Session prompt:

> Read AGENTS.md, docs/PROGRESS.md and packages/pwa/AGENTS.md. Implement Phase 5 (Playwright E2E vs
> server + mock adapter serving the built PWA). Finish when `pnpm check` and the E2E job are green.

## Known issues / notes

- Contract decisions (Phase 2): a turn ends with `status` idle/error or `session.ended`; open messages/tool
  calls must be closed before it; `send` resolves on acceptance. Server can reuse `validateStream`.
- Server records user prompts as `role: user` delta/done (`user-<n>`). `resume` is untestable until an
  agent-native resume id reaches the client.
- `sessions.list` deferred (4a): PWA keeps session ids per device, rebuilds via `sync(0)`; other devices can't
  discover them. `ping` added (0.2.0): browsers can't see ws pings; an older server's `unsupported` = alive.
- No permission-resolved event: cards close on local answer, turn end or `not_found`; another device's answer
  shows only at turn end. `main.tsx`, `sw/sw.ts`, `browserSocket` are covered only by E2E (Phase 5).
- 4b deferrals: no syntax highlighting (copy only, bundle budget); no optimistic user bubble (draft kept until
  `prompt.send` is accepted; the server echoes the prompt); no "resume" in the drawer (needs a resume id);
  no current-editor/selection or AGENTS.md preselect in the picker (needs host API, Phase 6). SW needs a
  secure context: plain-http Tailscale/LAN gets no offline shell (Tailscale Serve https does).
- happy-dom breaks DOMPurify (NodeIterator); `markdown.test.ts` runs in jsdom (dev dep).
- Pairing: HTTP `POST /api/pair {code, deviceName}` → `{deviceId, token, protocolVersion}`. Context ignores `DEFAULT_IGNORE` + passed patterns only; `.gitignore` is not read (vscode impl in Phase 6).
- Server tests run the TS worker via `tsx` (dev dep); Phase 6 must bundle `child/worker` and pass `workerPath`.
- `pnpm-workspace.yaml` `minimumReleaseAgeExclude`: prune over time. Placeholder packages keep smoke tests.
- Deviations from architecture §5–6: adapters emit `AgentEvent`; `respond(requestId, optionId)`;
  `StartOptions` = `{cwd, model?, resumeId?}`; `hello` carries `token`; `response` frame + `ErrorCode`.
- Enums (status state, end reason, error code) are closed: adding a value is a major bump.
