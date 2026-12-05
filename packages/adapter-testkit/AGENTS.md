# packages/adapter-testkit — the adapter contract

An adapter is accepted when `runAdapterContract` passes in its own test file:

```ts
import { runAdapterContract } from '@agent-bridge/adapter-testkit';
runAdapterContract('my-agent', {
  createAdapter: () => createMyAdapter(),
  prompts: { simple: '…', permission: '…', long: '…' }, // permission/long required iff the capability
});
```

| File          | Holds                                                                |
| ------------- | -------------------------------------------------------------------- |
| `contract.ts` | `runAdapterContract(name, opts)` — registers the vitest suite        |
| `validate.ts` | `validateStream(events)` → violations (pure; reusable by the server) |
| `recorder.ts` | `EventRecorder` — drains `session.events`, `waitFor`, `waitForClose` |

## The contract

- First event `session.started`, with `agent.id === adapter.id` and `capabilities` equal to `capabilities()`.
- `session.interrupt` exists iff `interrupt`; `session.respond` exists iff `permissions`.
- `send` resolves once the prompt is accepted (not when the turn ends — it may wait on a permission).
- A turn ends with `status` `idle` (or `error` for a failed turn), or `session.ended`. Before that turn-end
  `status`, every opened message has `message.done` and every `tool.call` has a `tool.result`
  (use `cancelled` on interrupt).
- `permission.request` pauses the turn until `respond`; unknown request/option ids reject. Each request
  that stops waiting gets one `permission.resolved`: with `optionId` when answered, without when the
  agent withdrew it or the turn was interrupted/ended.
- `interrupt` ends the running turn; the session stays usable. With no turn it is a no-op.
- `dispose` emits `session.ended` (last event), completes the iterator, is idempotent; `send` then rejects.
- Not covered yet: `resume` (needs an agent-native id on the wire — see docs/PROGRESS.md).
