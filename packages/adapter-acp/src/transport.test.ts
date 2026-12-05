import { describe, expect, it } from 'vitest';
import { agentEnv } from './transport.js';

describe('agentEnv', () => {
  it('keeps the worker env, adds extras, and drops ELECTRON_RUN_AS_NODE', () => {
    expect(
      agentEnv({ PATH: '/bin', KEY: 'a', ELECTRON_RUN_AS_NODE: '1' }, { KEY: 'b', EXTRA: 'x' }),
    ).toEqual({ PATH: '/bin', KEY: 'b', EXTRA: 'x' });
    expect(agentEnv({ PATH: '/bin' }, undefined)).toEqual({ PATH: '/bin' });
  });
});
