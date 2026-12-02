import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ContextRef } from '@agent-bridge/protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ContextError,
  type ContextService,
  createFsContextService,
  matchTier,
  rankPaths,
} from './service.js';

let base: string;
let ws: string;
let svc: ContextService;

async function put(path: string, content: string | Buffer): Promise<void> {
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, content);
}

beforeAll(async () => {
  base = await mkdtemp(join(tmpdir(), 'ab-context-'));
  ws = join(base, 'ws');
  await put(join(ws, 'src/app.ts'), 'line1\nline2\r\nline3\nline4');
  await put(join(ws, 'src/util/strings.ts'), 'export {}');
  await put(join(ws, 'README.md'), '# hi');
  await put(join(ws, '.env'), 'SECRET=1');
  await put(join(ws, 'node_modules/dep/index.js'), 'x');
  await put(join(ws, 'big.txt'), 'x'.repeat(2048));
  await put(join(ws, 'bin.dat'), Buffer.from([1, 0, 2]));
  await put(join(ws, 'gen/out.ts'), 'generated');
  await put(join(base, 'outside.txt'), 'nope');
  await symlink(join(base, 'outside.txt'), join(ws, 'escape.txt'));
  await symlink(join(ws, '.env'), join(ws, 'env-link'));
  await symlink(base, join(ws, 'parent-dir'));
  svc = createFsContextService({
    roots: [{ name: 'ws', path: ws }],
    ignore: ['gen'],
    maxFileBytes: 1024,
  });
});

afterAll(async () => {
  await rm(base, { recursive: true, force: true });
});

async function code(ref: unknown): Promise<string> {
  try {
    await svc.resolve([ref as ContextRef]);
    return 'ok';
  } catch (e) {
    return e instanceof ContextError ? e.code : `unexpected: ${String(e)}`;
  }
}

describe('resolve: confinement table', () => {
  it.each([
    ['src/app.ts', 'ok'],
    ['./src/app.ts', 'ok'],
    ['src\\app.ts', 'ok'],
    ['../outside.txt', 'invalid_path'],
    ['src/../../outside.txt', 'invalid_path'],
    ['/etc/passwd', 'invalid_path'],
    ['C:/Windows/win.ini', 'invalid_path'],
    ['\\\\server\\share', 'invalid_path'],
    ['a\0b', 'invalid_path'],
    ['', 'invalid_path'],
    ['escape.txt', 'outside_workspace'],
    ['parent-dir/outside.txt', 'outside_workspace'],
    ['env-link', 'ignored'],
    ['.env', 'ignored'],
    ['.ENV', 'ignored'],
    ['node_modules/dep/index.js', 'ignored'],
    ['gen/out.ts', 'ignored'],
    ['missing.ts', 'not_found'],
    ['src', 'not_a_file'],
    ['big.txt', 'too_large'],
    ['bin.dat', 'binary'],
  ])('%j -> %s', async (path, expected) => {
    expect(await code({ kind: 'file', path })).toBe(expected);
  });

  it('rejects malformed refs', async () => {
    expect(await code({ kind: 'folder', path: 'src' })).toBe('invalid_path');
    expect(await code({ kind: 'range', path: 'src/app.ts', startLine: 3, endLine: 1 })).toBe(
      'invalid_path',
    );
  });
});

describe('resolve: content', () => {
  it('returns the whole file and slices ranges (CRLF tolerant, end clamped)', async () => {
    const out = await svc.resolve([
      { kind: 'file', path: 'README.md' },
      { kind: 'range', path: 'src/app.ts', startLine: 2, endLine: 3 },
      { kind: 'range', path: 'src/app.ts', startLine: 4, endLine: 99 },
    ]);
    expect(out.map((r) => r.content)).toEqual(['# hi', 'line2\nline3', 'line4']);
    expect(out[1]?.ref).toEqual({ kind: 'range', path: 'src/app.ts', startLine: 2, endLine: 3 });
  });

  it('rejects a range that starts past the end', async () => {
    expect(await code({ kind: 'range', path: 'src/app.ts', startLine: 5, endLine: 5 })).toBe(
      'bad_range',
    );
  });

  it('caps the total size of a batch', async () => {
    const small = createFsContextService({ roots: [{ name: 'ws', path: ws }], maxTotalBytes: 20 });
    const ref: ContextRef = { kind: 'file', path: 'src/app.ts' };
    await expect(small.resolve([ref, ref])).rejects.toMatchObject({ code: 'too_large' });
  });
});

describe('multi-root', () => {
  it('selects the root by first segment', async () => {
    const multi = createFsContextService({
      roots: [
        { name: 'ws', path: ws },
        { name: 'other', path: join(ws, 'src') },
      ],
    });
    const [a, b] = await multi.resolve([
      { kind: 'file', path: 'ws/README.md' },
      { kind: 'file', path: 'other/app.ts' },
    ]);
    expect(a?.content).toBe('# hi');
    expect(b?.content).toContain('line1');
    await expect(multi.resolve([{ kind: 'file', path: 'nope/a.ts' }])).rejects.toMatchObject({
      code: 'not_found',
    });
    await expect(multi.resolve([{ kind: 'file', path: 'ws' }])).rejects.toMatchObject({
      code: 'not_found',
    });
    expect(await multi.search('strings', 5)).toEqual([
      'other/util/strings.ts',
      'ws/src/util/strings.ts',
    ]);
  });
});

describe('options validation', () => {
  it('requires absolute, uniquely named roots', () => {
    expect(() => createFsContextService({ roots: [] })).toThrow();
    expect(() => createFsContextService({ roots: [{ name: 'a', path: 'rel' }] })).toThrow();
    expect(() =>
      createFsContextService({
        roots: [
          { name: 'a', path: ws },
          { name: 'a', path: base },
        ],
      }),
    ).toThrow();
  });
});

describe('search', () => {
  it('ranks basename matches first and never lists ignored files or symlinks', async () => {
    expect(await svc.search('app', 10)).toEqual(['src/app.ts']);
    expect(await svc.search('ut/str', 10)).toEqual(['src/util/strings.ts']);
    const all = await svc.search('', 100);
    expect(all).toContain('README.md');
    expect(
      all.some((p) => p.includes('node_modules') || p.includes('.env') || p.includes('gen/')),
    ).toBe(false);
    expect(all).not.toContain('escape.txt');
    expect(await svc.search('', 2)).toHaveLength(2);
  });

  it('stops after the entry budget', async () => {
    const tiny = createFsContextService({ roots: [{ name: 'ws', path: ws }], maxSearchEntries: 1 });
    expect((await tiny.search('', 100)).length).toBeLessThanOrEqual(1);
  });

  it('skips unreadable roots', async () => {
    const gone = createFsContextService({ roots: [{ name: 'x', path: join(base, 'missing') }] });
    expect(await gone.search('', 10)).toEqual([]);
  });
});

describe('matchTier', () => {
  it.each([
    ['src/app.ts', 'app', 4],
    ['src/myapp.ts', 'app', 3],
    ['app/main.ts', 'app/', 2],
    ['src/a_b_c.ts', 'abc', 1],
    ['src/x.ts', 'zzz', undefined],
    ['src/x.ts', '  ', 0],
  ])('%s ~ %j = %s', (path, q, tier) => {
    expect(matchTier(path, q)).toBe(tier);
  });
});

describe('rankPaths', () => {
  it('ranks by tier, then length, then name, and applies the limit', () => {
    const paths = ['src/myapp.ts', 'lib/app.ts', 'src/app.ts', 'a/p/p.md', 'zzz.ts'];
    expect(rankPaths(paths, 'app', 10)).toEqual([
      'lib/app.ts',
      'src/app.ts',
      'src/myapp.ts',
      'a/p/p.md',
    ]);
    expect(rankPaths(paths, 'app', 1)).toEqual(['lib/app.ts']);
  });
});
