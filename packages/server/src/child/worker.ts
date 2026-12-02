/**
 * Child-process entry (hard rule 9): hosts one adapter session and relays it over IPC. Runs outside the
 * server process, so it imports nothing from the server and reaches the adapter only by dynamic import.
 */
import type { AgentAdapter, AgentSession } from '@agent-bridge/protocol';
import type { AdapterModuleSpec, FromWorker, SessionMethod, ToWorker } from './ipc.js';

function post(msg: FromWorker): void {
  process.send?.(msg);
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

async function load(spec: AdapterModuleSpec): Promise<AgentAdapter> {
  const mod: Record<string, unknown> = await import(spec.module);
  const name = spec.exportName ?? 'createAdapter';
  const factory = mod[name];
  if (typeof factory !== 'function') throw new Error(`adapter module has no ${name} export`);
  return (await factory(spec.options)) as AgentAdapter;
}

let session: AgentSession | undefined;

async function call(s: AgentSession, m: SessionMethod): Promise<void> {
  switch (m.method) {
    case 'send':
      return s.send(m.prompt);
    case 'interrupt':
      if (!s.interrupt) throw new Error('interrupt is not supported');
      return s.interrupt();
    case 'respond':
      if (!s.respond) throw new Error('permissions are not supported');
      return s.respond(m.requestId, m.optionId);
    case 'dispose':
      return s.dispose();
  }
}

async function handle(msg: ToWorker): Promise<void> {
  switch (msg.t) {
    case 'describe': {
      const adapter = await load(msg.spec);
      const description = {
        id: adapter.id,
        displayName: adapter.displayName,
        capabilities: adapter.capabilities(),
        ...(adapter.listModels ? { models: await adapter.listModels() } : {}),
      };
      post({ t: 'described', description });
      return;
    }
    case 'start': {
      const adapter = await load(msg.spec);
      const s = await adapter.start(msg.opts);
      session = s;
      post({ t: 'started' });
      for await (const event of s.events) post({ t: 'event', event });
      post({ t: 'end' });
      return;
    }
    case 'call': {
      const s = session;
      if (!s) {
        post({ t: 'result', id: msg.id, ok: false, error: 'no session' });
        return;
      }
      try {
        await call(s, msg);
        post({ t: 'result', id: msg.id, ok: true });
      } catch (e) {
        post({ t: 'result', id: msg.id, ok: false, error: message(e) });
      }
    }
  }
}

process.on('message', (msg: ToWorker) => {
  handle(msg).catch((e: unknown) => post({ t: 'fatal', error: message(e) }));
});
process.on('disconnect', () => process.exit(0));
