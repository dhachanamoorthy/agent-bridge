# Invariants

The rules in `AGENTS.md` → "Hard rules" are the canonical list. This file records how each is enforced.

| Invariant                                                          | Enforced by                                                  |
| ------------------------------------------------------------------ | ------------------------------------------------------------ |
| Package import boundaries (PWA → protocol only, adapters isolated) | `.dependency-cruiser.cjs` in `pnpm check`                    |
| No `any`, no `!`, no `console`, type-only imports                  | `biome.json` in `pnpm check`                                 |
| No unused files, exports or dependencies                           | `knip` in `pnpm check`                                       |
| Wire shapes validated; unknown types/fields tolerated              | `packages/protocol` parse + JSON Schema snapshot tests       |
| Monotonic `seq`, lossless `sync` replay                            | server integration + Playwright reconnect spec (Phases 3, 5) |
| Context paths confined to workspace roots                          | context table tests (Phase 3)                                |
| No unauthenticated listener, Origin checked                        | server integration tests (Phase 3)                           |
| Adapters behave identically on contract                            | `adapter-testkit` (Phase 2+)                                 |
| PWA ≤ 150 KB gzipped                                               | `size-limit` (Phase 4b)                                      |

Protocol versioning: semver in `PROTOCOL_VERSION`. Adding an optional field or event type = minor;
removing/renaming/changing meaning, or adding an enum value (old clients reject it), = major and needs an ADR.
The snapshot `packages/protocol/schema/protocol.schema.json` makes every wire change visible in review.
