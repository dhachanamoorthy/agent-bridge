import { describe, expect, it } from 'vitest';
import { VSCODE_EXTENSION_PROTOCOL } from './index.js';

describe('vscode-extension', () => {
  it('is wired to the protocol package', () => {
    expect(VSCODE_EXTENSION_PROTOCOL).toBeTypeOf('string');
  });
});
