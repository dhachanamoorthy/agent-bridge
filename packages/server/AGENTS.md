# packages/server — HTTP + WebSocket host

Imports `protocol` and `context` only (tests may also use `adapter-mock` and `adapter-testkit`).

| File               | Holds                                                                                     |
| ------------------ | ----------------------------------------------------------------------------------------- |
| `server.ts`        | `startServer(opts)`: bind check, Host check, `POST /api/pair`, `/ws` upgrade, static PWA  |
| `connection.ts`    | `Connection`: one socket's command handling (pure; `send`/`close` injected), `CloseCode`  |
| `sessions.ts`      | `SessionManager`: start sessions, stamp events, record user prompts, `subscribe` + replay |
| `event-log.ts`     | `EventLog`: per-session `seq`, ring buffer + optional JSONL file                          |
| `auth.ts`          | `DeviceRegistry`: one-time pairing codes → `ab1_` device tokens (stored as sha256)        |
| `network.ts`       | Address classes, `assertBindable`, Host/Origin rules (DNS-rebinding safe)                 |
| `rate-limit.ts`    | `FailureRateLimiter` per remote address (pairing + hello)                                 |
| `logger.ts`        | Redacting JSON logger (`redact`, `createLogger`, `silentLogger`)                          |
| `static.ts`        | Confined static file serving, CSP + security headers                                      |
| `child/adapter.ts` | `loadChildAdapter(spec)`: `AgentAdapter` proxy, one forked worker per session             |
| `child/worker.ts`  | Worker entry: `import(spec.module)[exportName](options)`, relays over IPC                 |

## Wire behaviour

- Socket must send `hello` with a device token within `helloTimeoutMs` (10 s); anything else first →
  `unauthorized` + close `4401`. Bad version → `4400`; too many failures per address → `4429`.
- `session.create` responds, then subscribes the connection from seq 0. `sync` sends the replay, then the
  response, then live events, all in one tick, so nothing is lost or duplicated. A connection only gets live
  events for sessions it created or synced. Re-`sync` replaces the subscription.
- User prompts are logged as `message.delta`/`message.done` with `role: user`, `messageId: user-<n>`.
- Missing `Origin` is allowed (non-browser clients still need a token); a present one must be same-origin with
  an allowed `Host` or be listed in `allowedOrigins`.

## Running agents

`loadChildAdapter({ module, exportName, options, env })` forks `child/worker` with a minimal env (PATH, HOME,
…, plus `env`). From source the worker is `.ts` and is run with `--import tsx` (dev only); the extension bundles a JS
worker and passes `workerPath` (then `import.meta` is never read). A worker exit becomes `session.ended { reason: 'error' }`. If the session's JSONL log cannot be opened,
`create` disposes the just-started agent and fails with `internal`.

Tests: `*.integration.test.ts` use real sockets and child processes (`pnpm test:integration`).
