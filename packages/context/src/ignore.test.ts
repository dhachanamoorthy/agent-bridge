import { describe, expect, it } from 'vitest';
import { createIgnoreMatcher, DEFAULT_IGNORE, gitignorePatterns } from './ignore.js';

describe('createIgnoreMatcher', () => {
  const defaults = createIgnoreMatcher(DEFAULT_IGNORE);

  it.each([
    ['.env', true],
    ['.ENV', true],
    ['config/.env.local', true],
    ['node_modules/x/index.js', true],
    ['a/.git/config', true],
    ['keys/server.pem', true],
    ['home/.ssh/id_rsa.pub', true],
    ['src/environment.ts', false],
    ['src/app.ts', false],
    ['docs/keynote.md', false],
  ])('defaults: %s -> %s', (path, expected) => {
    expect(defaults(path)).toBe(expected);
  });

  it('anchors patterns that contain a slash and ignores everything below a match', () => {
    const m = createIgnoreMatcher([
      'build/out',
      '/dist/',
      'src/**/gen',
      'logs/**',
      '# comment',
      '',
    ]);
    expect(m('build/out/a.js')).toBe(true);
    expect(m('x/build/out/a.js')).toBe(false);
    expect(m('dist/main.js')).toBe(true);
    expect(m('src/gen/a.ts')).toBe(true);
    expect(m('src/a/b/gen/a.ts')).toBe(true);
    expect(m('logs/2026/x.log')).toBe(true);
    expect(m('src/generated.ts')).toBe(false);
  });

  it('supports ? and treats a trailing slash as a segment pattern', () => {
    const m = createIgnoreMatcher(['tmp/', 'file?.txt']);
    expect(m('a/tmp/b')).toBe(true);
    expect(m('file1.txt')).toBe(true);
    expect(m('file12.txt')).toBe(false);
    expect(m('./a\\tmp')).toBe(true);
  });
});

describe('gitignorePatterns', () => {
  it('keeps patterns, drops comments, blanks and negations', () => {
    const text = '# deps\r\nnode_modules/\n\n/dist\n!keep.log\n*.log  \n\\#hash\n\\!bang\n';
    expect(gitignorePatterns(text)).toEqual(['node_modules/', '/dist', '*.log', '#hash', '!bang']);
  });

  it('feeds createIgnoreMatcher (negations stay ignored)', () => {
    const m = createIgnoreMatcher(gitignorePatterns('*.log\n!keep.log\n/out\n'));
    expect(m('a/keep.log')).toBe(true);
    expect(m('out/x.js')).toBe(true);
    expect(m('src/out/x.js')).toBe(false);
  });
});
