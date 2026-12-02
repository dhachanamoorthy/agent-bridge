# packages/protocol — frozen v0 (`PROTOCOL_VERSION` 0.1.0)

Single source of truth for wire shapes. Depends on `zod` only. Everything public is re-exported from `src/index.ts`.

| File             | Holds                                                                                     |
| ---------------- | ----------------------------------------------------------------------------------------- |
| `common.ts`      | `Id`, `Capabilities`, `ModelInfo`, `RelativePath`, `ContextRef` (`file` / `range`)        |
| `events.ts`      | `eventData` registry, `ProtocolEvent` (with envelope), `AgentEvent` (adapter output)      |
| `commands.ts`    | `commandSchemas` registry (request + result), `Command`, `Response`, `ErrorCode`          |
| `parse.ts`       | `parseEvent` / `parseCommand` / `parseServerMessage` → `ok` · `unknown` · `invalid`       |
| `adapter.ts`     | `AgentAdapter`, `AgentSession`, `Prompt`, `StartOptions`, `ResolvedContext` (TS only)     |
| `version.ts`     | `PROTOCOL_VERSION`, `checkCompatibility` (same major = compatible)                        |
| `json-schema.ts` | `protocolJsonSchema()`; snapshot at `schema/protocol.schema.json` (generated, not linted) |

## Rules

- Payload objects use `z.object` (strips unknown fields). Never `strictObject`.
- Adapters emit `AgentEvent`; only the server stamps `v/seq/sessionId/agentId/ts`.
- Wire responses: `{ type: 'response', id, ok, result | error }`; validate `result` with `parseResult(cmdType, result)`.

## Adding an event or command type

1. Add the payload schema and an entry in `eventData` / `commandSchemas`.
2. Add a member to `ProtocolEvent` and `AgentEvent` (or `Command`) — written out explicitly so unions narrow.
3. Add a sample to `test-fixtures.ts` (tsc fails until you do).
4. Bump `PROTOCOL_VERSION` per `docs/invariants.md`, then `pnpm vitest run --project @agent-bridge/protocol -u`.
