import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runAdapterContract } from '@agent-bridge/adapter-testkit';
import type { AgentEvent } from '@agent-bridge/protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadChildAdapter } from './adapter.js';

const mockModule = import.meta.resolve('@agent-bridge/adapter-mock');
const mock = (timeScale: number) =>
  loadChildAdapter({ module: mockModule, exportName: 'createMockAdapter', options: { timeScale } });

// The same contract the in-process mock passes, through the IPC proxy (hard rule 9).
runAdapterContract('mock via child process', {
  createAdapter: () => mock(0),
  startOptions: { cwd: tmpdir() },
  prompts: { simple: 'hello there', permission: 'permission-storm', long: 'hang' },
  testTimeoutMs: 20_000,
});

async function drain(events: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const out: AgentEvent[] = [];
  for await (const e of events) out.push(e);
  return out;
}

describe('child process isolation', () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'ab-child-'));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('describes the adapter', async () => {
    const adapter = await mock(0);
    expect(adapter.id).toBe('mock');
    expect(adapter.capabilities().interrupt).toBe(true);
    expect((await adapter.listModels?.())?.map((m) => m.id)).toContain('mock-1');
  });

  it('turns a crashed agent process into session.ended(error)', async () => {
    const adapter = await mock(0);
    const session = await adapter.start({ cwd: dir });
    const events = drain(session.events);
    await session.send({ text: 'crash', context: [] });
    const all = await events;
    expect(all.at(-1)).toMatchObject({ type: 'session.ended', data: { reason: 'error' } });
    await session.dispose();
  });

  it('reports a killed worker and rejects later calls', async () => {
    const file = join(dir, 'exit-adapter.mjs');
    await writeFile(
      file,
      `export function createAdapter() {
        const caps = { interrupt: false, resume: false, permissions: false, attachments: false, diffs: false, modelSwitch: false };
        return {
          id: 'exit', displayName: 'Exit', capabilities: () => caps,
          async start() {
            return {
              events: (async function* () {
                yield { type: 'session.started', data: { agent: { id: 'exit', displayName: 'Exit' }, capabilities: caps, workspace: { name: 'x' } } };
                yield { type: 'bogus', data: {} };
                await new Promise(() => {});
              })(),
              async send() { setTimeout(() => process.exit(3), 10); },
              async dispose() {},
            };
          },
        };
      }`,
    );
    const adapter = await loadChildAdapter({ module: file });
    expect(adapter.listModels).toBeUndefined();
    const session = await adapter.start({ cwd: dir });
    expect(session.interrupt).toBeUndefined();
    expect(session.respond).toBeUndefined();
    const events = drain(session.events);
    await session.send({ text: 'x', context: [] });
    const all = await events;
    expect(all.map((e) => e.type)).toEqual(['session.started', 'session.ended']);
    expect(all[1]).toMatchObject({
      data: { reason: 'error', error: expect.stringContaining('code 3') },
    });
    await expect(session.send({ text: 'y', context: [] })).rejects.toThrow(/exited/);
    await session.dispose();
  });

  it('rejects modules without the factory and failing starts', async () => {
    await expect(loadChildAdapter({ module: mockModule })).rejects.toThrow(/createAdapter/);
    const file = join(dir, 'bad-start.mjs');
    await writeFile(
      file,
      `export const createAdapter = () => ({ id: 'b', displayName: 'B',
        capabilities: () => ({ interrupt: false, resume: false, permissions: false, attachments: false, diffs: false, modelSwitch: false }),
        start: async () => { throw new Error('no agent binary'); } });`,
    );
    const adapter = await loadChildAdapter({ module: file });
    await expect(adapter.start({ cwd: dir })).rejects.toThrow('no agent binary');
  });

  it('times out a worker that never answers', async () => {
    const file = join(dir, 'slow.mjs');
    await writeFile(file, `export const createAdapter = () => new Promise(() => {});`);
    await expect(loadChildAdapter({ module: file, timeoutMs: 300 })).rejects.toThrow(/timed out/);
  });

  it('gives a slow start its own budget (startTimeoutMs), not the describe timeout', async () => {
    const file = join(dir, 'slow-start.mjs');
    await writeFile(
      file,
      `export const createAdapter = () => ({ id: 's', displayName: 'S',
        capabilities: () => ({ interrupt: false, resume: false, permissions: false, attachments: false, diffs: false, modelSwitch: false }),
        start: () => new Promise((r) => setTimeout(() => r({
          events: (async function* () {})(), send: async () => {}, dispose: async () => {} }), 600)) });`,
    );
    const quick = await loadChildAdapter({ module: file, timeoutMs: 300 });
    await expect(quick.start({ cwd: dir })).rejects.toThrow(/timed out/);
    const patient = await loadChildAdapter({ module: file, timeoutMs: 300, startTimeoutMs: 5000 });
    const session = await patient.start({ cwd: dir });
    await session.dispose();
  }, 20_000);
});
