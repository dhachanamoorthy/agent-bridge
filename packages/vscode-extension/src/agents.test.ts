import { describe, expect, it } from 'vitest';
import { type AgentEntry, bundledAgents, selectAgents } from './agents.js';

const entry = (id: string): AgentEntry => ({ id, label: id, module: `/x/${id}.mjs` });

describe('bundledAgents', () => {
  it('points at modules inside the dist directory', () => {
    expect(bundledAgents('/ext/dist')).toEqual([
      expect.objectContaining({ id: 'mock', module: '/ext/dist/adapters/mock.mjs' }),
    ]);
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
