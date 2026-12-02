import { describe, expect, it } from 'vitest';
import { emptySession, type SessionView, type TimelineItem } from '../state/reducer.js';
import { announcement } from './announce.js';

const withItems = (...items: TimelineItem[]): SessionView => ({
  ...emptySession('s1', 'mock'),
  items,
});

describe('announcement', () => {
  it('is silent for an empty session, user messages and plain tool calls', () => {
    expect(announcement(withItems())).toBe('');
    expect(
      announcement(withItems({ kind: 'message', id: 'u', role: 'user', text: 'x', done: true })),
    ).toBe('');
    expect(announcement(withItems({ kind: 'tool', id: 't', name: 'read', summary: '' }))).toBe('');
    expect(announcement(withItems({ kind: 'event', id: '1', type: 'diff', data: {} }))).toBe('');
  });

  it('announces streaming once and the reply when complete (truncated)', () => {
    const msg = (text: string, done: boolean): TimelineItem => ({
      kind: 'message',
      id: 'a',
      role: 'assistant',
      text,
      done,
    });
    expect(announcement(withItems(msg('par', false)))).toBe('Agent is responding');
    expect(announcement(withItems(msg(' Hello\n  world ', true)))).toBe(
      'Agent replied: Hello world',
    );
    expect(announcement(withItems(msg('y'.repeat(300), true)))).toHaveLength(
      'Agent replied: '.length + 201,
    );
  });

  it('announces pending permissions, failed tools and the end of the session', () => {
    const perm = (state: 'pending' | 'closed'): TimelineItem => ({
      kind: 'permission',
      id: 'r',
      action: 'Run ls',
      detail: '',
      options: [],
      state,
    });
    expect(announcement(withItems(perm('pending')))).toBe('Permission needed: Run ls');
    expect(announcement(withItems(perm('closed')))).toBe('');
    expect(
      announcement(
        withItems({
          kind: 'tool',
          id: 't',
          name: 'bash',
          summary: '',
          result: { callId: 't', status: 'error' },
        }),
      ),
    ).toBe('Tool failed: bash');
    expect(announcement({ ...withItems(), ended: { reason: 'completed' } })).toBe('Session ended');
    expect(announcement({ ...withItems(), ended: { reason: 'error', error: 'boom' } })).toBe(
      'Session ended: boom',
    );
  });
});
