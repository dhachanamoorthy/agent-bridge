import { describe, expect, it } from 'vitest';
import { ADAPTER_CLAUDE_CODE_PROTOCOL } from './index.js';

describe('adapter-claude-code', () => {
  it('is wired to the protocol package', () => {
    expect(ADAPTER_CLAUDE_CODE_PROTOCOL).toBeTypeOf('string');
  });
});
