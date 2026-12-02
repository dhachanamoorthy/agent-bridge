import { describe, expect, it } from 'vitest';
import { ADAPTER_MOCK_PROTOCOL } from './index.js';

describe('adapter-mock', () => {
  it('is wired to the protocol package', () => {
    expect(ADAPTER_MOCK_PROTOCOL).toBeTypeOf('string');
  });
});
