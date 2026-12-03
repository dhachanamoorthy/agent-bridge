import { CLAUDE_CODE_ID, createClaudeCodeAdapter } from '@agent-bridge/adapter-claude-code';
import { createMockAdapter } from '@agent-bridge/adapter-mock';
import { describe, expect, it } from 'vitest';
import { type AgentEntry, bundledAgents, selectAgents } from './agents.js';

const entry = (id: string): AgentEntry => ({ id, label: id, module: `/x/${id}.mjs` });

describe('bundledAgents', () => {
  it('offers Claude Code with the CLI path, and the mock only when enabled', () => {
    expect(bundledAgents('/ext/dist', { claudeExecutable: '/bin/claude', mock: true })).toEqual([
      expect.objectContaining({
        id: 'claude-code',
        module: '/ext/dist/adapters/claude-code.mjs',
        exportName: 'createClaudeCodeAdapter',
        options: { executable: '/bin/claude' },
      }),
      expect.objectContaining({ id: 'mock', module: '/ext/dist/adapters/mock.mjs' }),
    ]);
    expect(bundledAgents('/ext/dist', { mock: false })).toEqual([]);
  });

  it("uses each adapter's own id", () => {
    const ids = bundledAgents('/d', { claudeExecutable: 'claude', mock: true }).map((e) => e.id);
    expect(ids).toEqual([CLAUDE_CODE_ID, createMockAdapter().id]);
    expect(createClaudeCodeAdapter().id).toBe(CLAUDE_CODE_ID);
  });
});

describe('selectAgents', () => {
  const all = [entry('a'), entry('b'), entry('c')];
  const ids = (list: AgentEntry[]) => list.map((e) => e.id);

  it('keeps all when nothing is allowed explicitly', () => {
    expect(ids(selectAgents(all, []))).toEqual(['a', 'b', 'c']);
  });

  it('filters by allowedAgents and moves the default first', () => {
    expect(ids(selectAgents(all, ['a', 'c']))).toEqual(['a', 'c']);
    expect(ids(selectAgents(all, [], 'c'))).toEqual(['c', 'a', 'b']);
    expect(ids(selectAgents(all, ['a', 'b'], 'c'))).toEqual(['a', 'b']);
    expect(ids(selectAgents(all, [], 'a'))).toEqual(['a', 'b', 'c']);
  });
});
