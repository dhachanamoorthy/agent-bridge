import type { CommandData, CommandType } from './commands.js';
import type { EventData, EventType } from './events.js';

const caps = {
  interrupt: true,
  resume: false,
  permissions: true,
  attachments: false,
  diffs: false,
  modelSwitch: false,
};

/** One valid payload per event type. Typed so adding an event type without a sample fails tsc. */
export const sampleEventData: { [T in EventType]: EventData<T> } = {
  'session.started': {
    agent: { id: 'mock', displayName: 'Mock' },
    model: 'm1',
    capabilities: caps,
    workspace: { name: 'demo' },
  },
  'session.ended': { reason: 'completed' },
  'message.delta': { messageId: 'm1', role: 'assistant', text: 'Hel' },
  'message.done': { messageId: 'm1', usage: { inputTokens: 3, outputTokens: 5 } },
  'tool.call': { callId: 'c1', name: 'read', summary: 'Read a.ts', input: { path: 'a.ts' } },
  'tool.result': { callId: 'c1', status: 'ok', output: 'x' },
  'permission.request': {
    requestId: 'r1',
    action: 'Run shell command',
    detail: 'rm -rf build',
    options: [
      { id: 'allow', label: 'Allow', decision: 'allow' },
      { id: 'deny', label: 'Deny', decision: 'deny' },
    ],
  },
  'permission.resolved': { requestId: 'r1', optionId: 'allow' },
  status: { state: 'thinking' },
  diff: {
    path: 'src/a.ts',
    hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-a', '+b'] }],
  },
};

/** One valid payload per command type. */
export const sampleCommandData: { [T in CommandType]: CommandData<T> } = {
  hello: { protocolVersion: '0.1.0', client: { name: 'pwa', version: '0.0.1' }, token: 't' },
  'session.create': { agentId: 'mock' },
  'prompt.send': {
    sessionId: 's1',
    text: 'hi',
    context: [
      { kind: 'file', path: 'README.md' },
      { kind: 'range', path: 'src/a.ts', startLine: 1, endLine: 3 },
    ],
  },
  interrupt: { sessionId: 's1' },
  'permission.respond': { sessionId: 's1', requestId: 'r1', optionId: 'allow' },
  'agents.list': {},
  ping: {},
  'files.search': { query: 'app', limit: 10 },
  sync: { sessionId: 's1', afterSeq: 0 },
};

export function envelope(type: string, data: unknown, seq = 1): Record<string, unknown> {
  return { v: '0.1.0', seq, sessionId: 's1', agentId: 'mock', ts: 1_700_000_000_000, type, data };
}
