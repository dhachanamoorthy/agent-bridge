import { describe, expect, it } from 'vitest';
import { ADAPTER_TESTKIT_PROTOCOL } from './index.js';

describe('adapter-testkit', () => {
  it('is wired to the protocol package', () => {
    expect(ADAPTER_TESTKIT_PROTOCOL).toBeTypeOf('string');
  });
});
