import { describe, expect, it } from 'vitest';
import { EventRecorder } from './recorder.js';
import { isTurnEnd, validateStream } from './validate.js';

const caps = {
  interrupt: false,
  resume: false,
  permissions: false,
  attachments: false,
  diffs: false,
  modelSwitch: false,
};
const started = {
  type: 'session.started',
  data: { agent: { id: 'x', displayName: 'X' }, capabilities: caps, workspace: { name: 'w' } },
};
const delta = (messageId: string, role = 'assistant') => ({
  type: 'message.delta',
  data: { messageId, role, text: 'a' },
});
const done = (messageId: string) => ({ type: 'message.done', data: { messageId } });
const call = (callId: string) => ({ type: 'tool.call', data: { callId, name: 'n', summary: 's' } });
const result = (callId: string) => ({ type: 'tool.result', data: { callId, status: 'ok' } });
const perm = (requestId: string) => ({
  type: 'permission.request',
  data: {
    requestId,
    action: 'a',
    detail: 'd',
    options: [{ id: 'o', label: 'O', decision: 'allow' }],
  },
});
const idle = { type: 'status', data: { state: 'idle' } };
const ended = { type: 'session.ended', data: { reason: 'disposed' } };

describe('validateStream', () => {
  it('accepts a well-formed stream', () => {
    const diff = { type: 'diff', data: { path: 'a.ts', hunks: [] } };
    const events = [started, delta('m'), call('c'), result('c'), done('m'), perm('p'), diff, idle];
    expect(validateStream([...events, ended])).toEqual([]);
  });

  it.each([
    ['invalid event', [started, { type: 'nope', data: {} }], 'invalid'],
    ['first event', [idle], 'first event must be session.started'],
    ['after end', [started, ended, idle], 'status after session.ended'],
    ['duplicate start', [started, started], 'duplicate session.started'],
    ['delta after done', [started, delta('m'), done('m'), delta('m')], 'finished message'],
    ['role change', [started, delta('m'), delta('m', 'user')], 'changed role'],
    ['unknown done', [started, done('m')], 'unknown message'],
    ['duplicate done', [started, delta('m'), done('m'), done('m')], 'duplicate done'],
    ['duplicate call', [started, call('c'), call('c')], 'duplicate tool.call'],
    ['unknown result', [started, result('c')], 'unknown call'],
    ['duplicate result', [started, call('c'), result('c'), result('c')], 'duplicate result'],
    ['duplicate request', [started, perm('p'), perm('p')], 'duplicate permission.request'],
    [
      'resolved unknown request',
      [started, { type: 'permission.resolved', data: { requestId: 'x' } }],
      'resolved unknown permission x',
    ],
    [
      'resolved twice',
      [
        started,
        perm('p'),
        { type: 'permission.resolved', data: { requestId: 'p', optionId: 'a' } },
        { type: 'permission.resolved', data: { requestId: 'p' } },
      ],
      'duplicate permission.resolved p',
    ],
    ['open message', [started, delta('m'), idle], 'message m open'],
    ['open call', [started, call('c'), idle], 'tool call c open'],
  ])('flags %s', (_name, events, message) => {
    expect(validateStream(events).join('\n')).toContain(message);
  });

  it('isTurnEnd recognises idle, error and session.ended only', () => {
    expect(isTurnEnd({ type: 'status', data: { state: 'error' } })).toBe(true);
    expect(isTurnEnd({ type: 'status', data: { state: 'running' } })).toBe(false);
    expect(isTurnEnd({ type: 'session.ended', data: { reason: 'completed' } })).toBe(true);
  });
});

describe('EventRecorder', () => {
  async function* from(items: unknown[], fail?: Error) {
    for (const item of items) yield item;
    if (fail) throw fail;
  }

  it('records events and resolves waits', async () => {
    const rec = new EventRecorder(from([started, idle]));
    expect(await rec.waitFor((e) => e.type === 'status')).toBe(1);
    await rec.waitForClose();
    expect(rec.closed).toBe(true);
    expect(rec.error).toBeUndefined();
  });

  it('rejects a wait when the stream closes first, and records iterator errors', async () => {
    const boom = new Error('boom');
    const rec = new EventRecorder(from([started], boom));
    await expect(rec.waitFor((e) => e.type === 'status', { what: 'idle' })).rejects.toThrow(
      'stream closed before idle',
    );
    expect(rec.error).toBe(boom);
  });

  it('times out', async () => {
    const rec = new EventRecorder({
      [Symbol.asyncIterator]: () => ({
        next: () => new Promise<IteratorResult<unknown>>(() => {}),
      }),
    });
    await expect(rec.waitFor(() => true, { timeoutMs: 10 })).rejects.toThrow('timed out');
    await expect(rec.waitForClose(10)).rejects.toThrow('did not complete');
  });
});
