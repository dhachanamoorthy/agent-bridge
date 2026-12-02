import { describe, expect, it } from 'vitest';
import { ContextRef, RelativePath } from './common.js';

describe('RelativePath', () => {
  it.each(['README.md', 'src/a.ts', 'a/b/c..d/e.ts', '.github/ci.yml', 'dir\\file.ts'])(
    'accepts %s',
    (p) => {
      expect(RelativePath.safeParse(p).success).toBe(true);
    },
  );

  it.each([
    '',
    '/etc/passwd',
    '\\\\server\\share',
    'C:\\Windows',
    'c:/x',
    '../secret',
    'src/../../x',
    'src\\..\\x',
    '..',
    'a\0b',
  ])('rejects %j', (p) => {
    expect(RelativePath.safeParse(p).success).toBe(false);
  });
});

describe('ContextRef', () => {
  it('accepts file and range refs', () => {
    expect(ContextRef.parse({ kind: 'file', path: 'a.ts' })).toEqual({
      kind: 'file',
      path: 'a.ts',
    });
    expect(ContextRef.parse({ kind: 'range', path: 'a.ts', startLine: 2, endLine: 2 })).toEqual({
      kind: 'range',
      path: 'a.ts',
      startLine: 2,
      endLine: 2,
    });
  });

  it.each([
    { kind: 'range', path: 'a.ts', startLine: 5, endLine: 4 },
    { kind: 'range', path: 'a.ts', startLine: 0, endLine: 4 },
    { kind: 'range', path: 'a.ts', startLine: 1.5, endLine: 4 },
    { kind: 'file', path: '/abs' },
    { kind: 'contents', path: 'a.ts', text: 'x' },
  ])('rejects %j', (ref) => {
    expect(ContextRef.safeParse(ref).success).toBe(false);
  });

  it('strips unknown fields', () => {
    expect(ContextRef.parse({ kind: 'file', path: 'a.ts', content: 'leak' })).toEqual({
      kind: 'file',
      path: 'a.ts',
    });
  });
});
