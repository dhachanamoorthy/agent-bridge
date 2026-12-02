import { describe, expect, it } from 'vitest';
import { CONTEXT_PROTOCOL } from './index.js';

describe('context', () => {
  it('is wired to the protocol package', () => {
    expect(CONTEXT_PROTOCOL).toBeTypeOf('string');
  });
});
