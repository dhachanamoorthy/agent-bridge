# Invariants

The rules in `AGENTS.md` → "Hard rules" are the canonical list. This file records how each is enforced.

| Invariant                                                                  | Enforced by                                                        |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Package import boundaries (PWA → protocol only, adapters isolated)         | `.dependency-cruiser.cjs` in `pnpm check`                          |
| No `any`, no `!`, no `console`, type-only imports                          | `biome.json` in `pnpm check`                                       |
| No unused files, exports or dependencies                                   | `knip` in `pnpm check`                                             |
| Wire shapes validated; unknown types/fields tolerated                      | `packages/protocol` parse + JSON Schema snapshot tests             |
| Monotonic `seq`, lossless `sync` replay                                    | `server.integration.test.ts` reconnect spec; `e2e/specs/reconnect` |
| Context paths confined to workspace roots                                  | `context/src/service.test.ts` confinement table                    |
| No unauthenticated listener, Origin checked                                | `network.test.ts`, `server.integration.test.ts`                    |
| Tunnels only via a loopback bind; proxy headers trusted only from loopback | `bridge.test.ts` (tunnels), `network.test.ts` (`clientAddress`)    |
| Adapters behave identically on contract                                    | `adapter-testkit` (Phase 2+), also via the child-process proxy     |
| PWA ≤ 150 KB gzipped                                                       | `size-limit` (Phase 4b)                                            |

Protocol versioning: semver in `PROTOCOL_VERSION`. Adding an optional field or event type = minor;
removing/renaming/changing meaning, or adding an enum value (old clients reject it), = major and needs an ADR.
The snapshot `packages/protocol/schema/protocol.schema.json` makes every wire change visible in review.
