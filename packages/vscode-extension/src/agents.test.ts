import { type AcpAdapterOptions, createAcpAdapter } from '@agent-bridge/adapter-acp';
import { CLAUDE_CODE_ID, createClaudeCodeAdapter } from '@agent-bridge/adapter-claude-code';
import { createMockAdapter } from '@agent-bridge/adapter-mock';
import { describe, expect, it } from 'vitest';
import { type AgentEntry, bundledAgents, selectAgents, workerEnv } from './agents.js';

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

  it('offers each configured ACP agent through the generic adapter', () => {
    const acp = [
      { id: 'one', name: 'One', command: '/bin/one', args: ['--acp'], env: { K: 'v' } },
      { id: 'two', name: 'Two', command: 'two', args: [] },
    ];
    expect(bundledAgents('/ext/dist', { mock: false, acp })).toEqual([
      {
        id: 'one',
        label: 'One',
        module: '/ext/dist/adapters/acp.mjs',
        exportName: 'createAcpAdapter',
        inheritEnv: true,
        startTimeoutMs: 75_000,
        options: {
          id: 'one',
          displayName: 'One',
          command: '/bin/one',
          args: ['--acp'],
          env: { K: 'v' },
        },
      },
      expect.objectContaining({
        id: 'two',
        options: { id: 'two', displayName: 'Two', command: 'two', args: [] },
      }),
    ]);
    const options = bundledAgents('/d', { mock: false, acp }).map((e) => e.options);
    expect(createAcpAdapter(options[0] as AcpAdapterOptions).id).toBe('one');
  });

  it("uses each adapter's own id", () => {
    const ids = bundledAgents('/d', { claudeExecutable: 'claude', mock: true }).map((e) => e.id);
    expect(ids).toEqual([CLAUDE_CODE_ID, createMockAdapter().id]);
    expect(createClaudeCodeAdapter().id).toBe(CLAUDE_CODE_ID);
  });
});

describe('workerEnv', () => {
  const host = { PATH: '/bin', GEMINI_API_KEY: 'k', UNSET: undefined };

  it('passes the host environment only to entries that inherit it', () => {
    expect(workerEnv({}, host, false)).toBeUndefined();
    expect(workerEnv({}, host, true)).toEqual({ ELECTRON_RUN_AS_NODE: '1' });
    expect(workerEnv({ inheritEnv: true }, host, false)).toEqual({
      PATH: '/bin',
      GEMINI_API_KEY: 'k',
    });
    expect(workerEnv({ inheritEnv: true }, host, true)).toEqual({
      PATH: '/bin',
      GEMINI_API_KEY: 'k',
      ELECTRON_RUN_AS_NODE: '1',
    });
  });

  it('does not let built-in agents inherit it', () => {
    const entries = bundledAgents('/d', { claudeExecutable: 'claude', mock: true });
    expect(entries.every((e) => e.inheritEnv === undefined)).toBe(true);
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
