# packages/pwa — mobile chat client (Preact + Vite)

Imports `protocol` only (depcruise enforces, tests included). Build: `pnpm --filter @agent-bridge/pwa build`
→ `dist/` (served by the server's `staticDir`). Tests run in happy-dom (`vite.config.ts` `test` block).

| File                     | Holds                                                                                     |
| ------------------------ | ----------------------------------------------------------------------------------------- |
| `transport/transport.ts` | `Transport`: hello, request/response ids, backoff reconnect, `ping` heartbeat, `wake()`   |
| `transport/backoff.ts`   | `backoffDelay` (exponential, equal jitter)                                                |
| `state/reducer.ts`       | Pure `reducer(AppState, Action)`: seq dedupe/gaps, timeline items, selectors              |
| `state/store.ts`         | Tiny subscribe/dispatch store                                                             |
| `state/persist.ts`       | Device credentials + session ids in `localStorage` (never history, never file contents)   |
| `client.ts`              | `Client`: transport ↔ store glue, re-`sync` on open/gap, user intents → commands          |
| `ui/registry.tsx`        | Renderer registry (item kind / event type → component), fallback card, error boundary     |
| `ui/controls.tsx`        | `controlsFor` (capability flags only) + `Composer`                                        |
| `ui/root.tsx`            | `Root` pairing gate + `Environment` (all browser globals injected; `main.tsx` wires them) |
| `pairing/`               | `POST /api/pair`, `#pair=<code>` QR fragment, pairing screen                              |
| `testing/`               | `FakeHost` (server wire semantics in memory), DOM helpers — test-only                     |

## Rules

- Every inbound frame goes through `parseServerMessage`. Unknown event types become fallback cards; invalid
  payloads only advance `seq`. Never throw on unknown input.
- The reducer is the only place state changes; it must stay pure and idempotent (replaying any prefix again
  is a no-op). Events with `seq <= lastSeq` are ignored. A live gap sets `needsSync` and holds later events;
  during a `sync` (`syncing`) forward gaps are accepted and counted in `missed` (server ring truncated).
- UI branches on `Capabilities` via `controlsFor`, never on `agentId` (hard rule 2). No per-agent renderer
  overrides (deliberate deviation from architecture §10).
- Permission cards never auto-answer. `closed` = the turn ended or another device answered.
- Browser APIs only through `Environment` / `SocketFactory` so everything is testable without a browser.
- Dev server: `pnpm --filter @agent-bridge/pwa dev` proxies `/api` and `/ws` to `AB_SERVER`
  (default `http://127.0.0.1:7420`); the server must list the Vite origin in `allowedOrigins`.
