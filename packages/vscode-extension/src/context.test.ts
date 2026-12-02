import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createWorkspaceContextService, toRootPath } from './context.js';

let base: string;

beforeAll(async () => {
  base = await mkdtemp(join(tmpdir(), 'ab-ext-ctx-'));
  await mkdir(join(base, 'a/src'), { recursive: true });
  await writeFile(join(base, 'a/src/app.ts'), 'export const app = 1;\n');
  await writeFile(join(base, 'a/notes.log'), 'private\n');
  await writeFile(join(base, 'a/.env'), 'KEY=1\n');
});

afterAll(() => rm(base, { recursive: true, force: true }));

describe('createWorkspaceContextService', () => {
  it('ranks listed files and drops ignored ones, by their path inside the root', async () => {
    const svc = createWorkspaceContextService({
      roots: [
        { name: 'a', path: join(base, 'a') },
        { name: 'b', path: join(base, 'b') },
      ],
      ignore: ['*.log'],
      listFiles: async () => ['a/src/app.ts', 'a/notes.log', 'a/.env', 'b\\app.test.ts', 'b/x.md'],
    });
    expect(await svc.search('app', 10)).toEqual(['a/src/app.ts', 'b/app.test.ts']);
    expect(await svc.search('', 1)).toHaveLength(1);
  });

  it('reads through the fs service with the same ignore rules', async () => {
    const svc = createWorkspaceContextService({
      roots: [{ name: 'a', path: join(base, 'a') }],
      ignore: ['*.log'],
      listFiles: async () => [],
    });
    const [resolved] = await svc.resolve([{ kind: 'file', path: 'src/app.ts' }]);
    expect(resolved?.content).toBe('export const app = 1;\n');
    await expect(svc.resolve([{ kind: 'file', path: 'notes.log' }])).rejects.toMatchObject({
      code: 'ignored',
    });
    await expect(svc.resolve([{ kind: 'file', path: '../outside' }])).rejects.toBeDefined();
  });

  it('reuses a listing briefly, and retries after a failed one', async () => {
    let now = 0;
    let calls = 0;
    let fail = true;
    const svc = createWorkspaceContextService({
      roots: [{ name: 'a', path: join(base, 'a') }],
      cacheMs: 100,
      now: () => now,
      listFiles: async (max) => {
        calls++;
        expect(max).toBe(50);
        if (fail) {
          fail = false;
          throw new Error('index not ready');
        }
        return ['src/app.ts'];
      },
      maxFiles: 50,
    });
    await expect(svc.search('app', 5)).rejects.toThrow('index not ready');
    expect(await svc.search('app', 5)).toEqual(['src/app.ts']);
    expect(await svc.search('ap', 5)).toEqual(['src/app.ts']);
    expect(calls).toBe(2);
    now = 101;
    await svc.search('app', 5);
    expect(calls).toBe(3);
  });
});

describe('toRootPath', () => {
  const roots = [
    { name: 'repo', path: '/w/repo' },
    { name: 'pkg', path: '/w/repo/packages/pkg' },
  ];

  it('picks the innermost root and prefixes it with several roots', () => {
    expect(toRootPath(roots, '/w/repo/README.md', true)).toBe('repo/README.md');
    expect(toRootPath(roots, '/w/repo/packages/pkg/src/a.ts', true)).toBe('pkg/src/a.ts');
    expect(toRootPath(roots.slice(0, 1), '/w/repo/src/a.ts', false)).toBe('src/a.ts');
  });

  it('rejects paths outside every root, and the root itself', () => {
    expect(toRootPath(roots, '/w/other/a.ts', true)).toBeUndefined();
    expect(toRootPath(roots, '/w/repo', true)).toBeUndefined();
    expect(toRootPath(roots, '/w/repository/a.ts', true)).toBeUndefined();
  });
});
