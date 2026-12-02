# e2e — Playwright end-to-end tests

The built PWA (`packages/pwa/dist`) against the real server, with the mock agent in a child process.
Not a product package: depcruise boundaries do not apply, and nothing imports it. Run with
`pnpm test:e2e` (builds the PWA first) or, after a build, `pnpm --filter @agent-bridge/e2e test`.
First time: `pnpm --filter @agent-bridge/e2e exec playwright install chromium webkit`.

| File                  | Holds                                                                                    |
| --------------------- | ---------------------------------------------------------------------------------------- |
| `harness/host.ts`     | `startHost`: temp workspace, `loadChildAdapter(mock)`, `SessionManager`, `startServer`   |
| `harness/fixtures.ts` | `host` (one per worker), `wire` (socket tap: record/drop/hold), `app` (paired page)      |
| `specs/pairing`       | QR fragment, typed/wrong/reused codes, stays paired across reloads                       |
| `specs/chat`          | Streaming markdown, tools, permissions, Stop, error/crash, context picker, drawer, theme |
| `specs/reconnect`     | Drops mid-stream, longer outage + Retry, pending permission across a drop: lossless      |
| `specs/offline`       | Service worker offline shell (covers `main.tsx` + `sw/sw.ts`)                            |
| `specs/a11y`          | axe (WCAG 2.1 AA) on pairing, home, chat, drawer, picker in light and dark               |

Projects: `iphone-webkit` (iPhone 15) and `pixel-chromium` (Pixel 7). Mock delays run at `timeScale 0.5`.

## Rules

- Select by role/label/text the user sees; CSS classes only for state that has no accessible name.
- Never sleep to wait for a result; wait for what the user would see. `idle()` only after the turn's
  last output is visible (right after `send` it can pass before the turn starts).
- After closing a sheet, `sheetsClosed()` before touching the page: the `<dialog>` stays modal until an
  effect runs, and input typed meanwhile is lost.
- `wire` uses `page.routeWebSocket`, which bypasses browser network emulation; specs that use
  `context.setOffline` set `tap: false`. WebKit's offline emulation does not cover WebSockets at all.
- Lossless = every `seq` 1..last delivered (repeats only across a drop) and the live transcript equals a
  reload's `sync(0)` rebuild. Permission answers are local-only (no resolved event), so they are
  normalized in that comparison.
