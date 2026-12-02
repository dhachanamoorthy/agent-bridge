import { describe, expect, it } from 'vitest';
import { type CommandType, commandSchemas } from './commands.js';
import { type EventType, eventData } from './events.js';
import {
  parseAgentEvent,
  parseCommand,
  parseEvent,
  parseResponse,
  parseResult,
  parseServerMessage,
} from './parse.js';
import { envelope, sampleCommandData, sampleEventData } from './test-fixtures.js';

const eventTypes = Object.keys(eventData) as EventType[];
const commandTypes = Object.keys(commandSchemas) as CommandType[];

describe('parseEvent', () => {
  it.each(eventTypes)('accepts a valid %s', (type) => {
    const input = envelope(type, sampleEventData[type]);
    expect(parseEvent(input)).toEqual({ kind: 'ok', value: input });
  });

  it('keeps raw', () => {
    const input = { ...envelope('status', { state: 'idle' }), raw: { native: 1 } };
    const r = parseEvent(input);
    expect(r.kind === 'ok' && r.value.raw).toEqual({ native: 1 });
  });

  it('ignores unknown fields at envelope and payload level', () => {
    const input = { ...envelope('status', { state: 'idle', future: 1 }), extra: true };
    expect(parseEvent(input)).toEqual({ kind: 'ok', value: envelope('status', { state: 'idle' }) });
  });

  it('classifies an unknown event type as unknown, not invalid', () => {
    expect(parseEvent(envelope('agent.dreamed', { anything: 1 }))).toEqual({
      kind: 'unknown',
      type: 'agent.dreamed',
    });
  });

  it.each([
    ['not an object', 'hello'],
    ['null', null],
    ['missing seq', { ...envelope('status', { state: 'idle' }), seq: undefined }],
    ['seq 0', envelope('status', { state: 'idle' }, 0)],
    ['fractional seq', envelope('status', { state: 'idle' }, 1.5)],
    ['empty sessionId', { ...envelope('status', { state: 'idle' }), sessionId: '' }],
    ['bad payload', envelope('message.delta', { messageId: 'm1', role: 'assistant' })],
    ['bad enum', envelope('status', { state: 'sleeping' })],
    [
      'no permission options',
      envelope('permission.request', { requestId: 'r', action: 'a', detail: '', options: [] }),
    ],
    ['absolute diff path', envelope('diff', { path: '/etc/x', hunks: [] })],
  ])('rejects %s', (_label, input) => {
    expect(parseEvent(input).kind).toBe('invalid');
  });

  it('reports the failing path', () => {
    const r = parseEvent(envelope('message.delta', { messageId: 'm1', role: 'assistant' }));
    expect(r).toEqual({ kind: 'invalid', error: expect.stringContaining('data.text') });
  });
});

describe('parseCommand', () => {
  it.each(commandTypes)('accepts a valid %s', (type) => {
    const input = { id: 'q1', type, data: sampleCommandData[type] };
    expect(parseCommand(input)).toEqual({ kind: 'ok', value: input });
  });

  it('classifies an unknown command as unknown', () => {
    expect(parseCommand({ id: 'q1', type: 'files.delete', data: {} })).toEqual({
      kind: 'unknown',
      type: 'files.delete',
    });
  });

  it('strips unknown fields (e.g. file contents smuggled into a ref)', () => {
    const r = parseCommand({
      id: 'q1',
      type: 'prompt.send',
      data: { sessionId: 's1', text: 'x', context: [{ kind: 'file', path: 'a', content: 'x' }] },
    });
    expect(r).toEqual({
      kind: 'ok',
      value: {
        id: 'q1',
        type: 'prompt.send',
        data: { sessionId: 's1', text: 'x', context: [{ kind: 'file', path: 'a' }] },
      },
    });
  });

  it.each([
    ['missing id', { type: 'agents.list', data: {} }],
    [
      'traversal in context',
      {
        id: 'q',
        type: 'prompt.send',
        data: { sessionId: 's', text: 'x', context: [{ kind: 'file', path: '../x' }] },
      },
    ],
    ['empty prompt', { id: 'q', type: 'prompt.send', data: { sessionId: 's', text: '' } }],
    ['negative afterSeq', { id: 'q', type: 'sync', data: { sessionId: 's', afterSeq: -1 } }],
    ['search limit too high', { id: 'q', type: 'files.search', data: { query: 'a', limit: 1000 } }],
  ])('rejects %s', (_label, input) => {
    expect(parseCommand(input).kind).toBe('invalid');
  });
});

describe('parseAgentEvent', () => {
  it.each(eventTypes)('accepts a valid %s without envelope', (type) => {
    const input = { type, data: sampleEventData[type] };
    expect(parseAgentEvent(input)).toEqual({ kind: 'ok', value: input });
  });

  it('rejects unknown types (adapters must speak the current protocol)', () => {
    expect(parseAgentEvent({ type: 'nope', data: {} }).kind).toBe('invalid');
  });
});

describe('responses', () => {
  it('parses success and error responses', () => {
    const ok = { type: 'response', id: 'q1', ok: true, result: { sessionId: 's1' } };
    const err = {
      type: 'response',
      id: 'q1',
      ok: false,
      error: { code: 'unauthorized', message: 'bad token' },
    };
    expect(parseResponse(ok)).toEqual({ kind: 'ok', value: ok });
    expect(parseResponse(err)).toEqual({ kind: 'ok', value: err });
    expect(parseResponse({ ...err, error: { code: 'teapot', message: '' } }).kind).toBe('invalid');
  });

  it('validates results against the sent command', () => {
    expect(parseResult('session.create', { sessionId: 's1', extra: 1 })).toEqual({
      kind: 'ok',
      value: { sessionId: 's1' },
    });
    expect(parseResult('files.search', { files: [{ path: '/etc/passwd' }] }).kind).toBe('invalid');
    expect(parseResult('sync', { lastSeq: 4 })).toEqual({ kind: 'ok', value: { lastSeq: 4 } });
  });
});

describe('parseServerMessage', () => {
  it('routes responses and events', () => {
    const response = { type: 'response', id: 'q1', ok: true, result: {} };
    expect(parseServerMessage(response)).toEqual({ kind: 'response', response });
    const event = envelope('status', { state: 'idle' });
    expect(parseServerMessage(event)).toEqual({ kind: 'event', event });
  });

  it('passes through unknown and invalid', () => {
    expect(parseServerMessage(envelope('future.thing', {})).kind).toBe('unknown');
    expect(parseServerMessage({ type: 'response', id: 'q1' }).kind).toBe('invalid');
    expect(parseServerMessage(42).kind).toBe('invalid');
  });
});
