import { describe, expect, it } from 'vitest';
import { findClaudeExecutable } from './claude-cli.js';

const has =
  (...files: string[]) =>
  (f: string) =>
    files.includes(f);

describe('findClaudeExecutable', () => {
  it('uses the configured path only', () => {
    expect(
      findClaudeExecutable({
        configured: '/x/claude',
        path: '/usr/bin',
        platform: 'linux',
        home: '/h',
        isExecutable: has('/x/claude', '/usr/bin/claude'),
      }),
    ).toEqual({ ok: true, path: '/x/claude' });
    const missing = findClaudeExecutable({
      configured: '/nope',
      path: '/usr/bin',
      platform: 'linux',
      home: '/h',
      isExecutable: has('/usr/bin/claude'),
    });
    expect(missing).toMatchObject({ ok: false, searched: ['/nope'] });
    if (!missing.ok) expect(missing.message).toMatch(/claudeCodePath/);
  });

  it('searches PATH first, then well-known install locations', () => {
    expect(
      findClaudeExecutable({
        path: '/a:/b/:',
        platform: 'darwin',
        home: '/Users/me',
        isExecutable: has('/b/claude', '/Users/me/.local/bin/claude'),
      }),
    ).toEqual({ ok: true, path: '/b/claude' });
    expect(
      findClaudeExecutable({
        path: undefined,
        platform: 'darwin',
        home: '/Users/me',
        isExecutable: has('/opt/homebrew/bin/claude'),
      }),
    ).toEqual({ ok: true, path: '/opt/homebrew/bin/claude' });
  });

  it('looks for claude.exe on Windows', () => {
    expect(
      findClaudeExecutable({
        path: 'C:\\npm;C:\\tools\\',
        platform: 'win32',
        home: 'C:\\Users\\me',
        isExecutable: has('C:\\tools\\claude.exe'),
      }),
    ).toEqual({ ok: true, path: 'C:\\tools\\claude.exe' });
  });

  it('reports what it searched when nothing is found', () => {
    const r = findClaudeExecutable({
      path: '/a:/a',
      platform: 'linux',
      home: '/h',
      isExecutable: () => false,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.searched[0]).toBe('/a/claude');
      expect(r.searched.filter((s) => s === '/a/claude')).toHaveLength(1);
      expect(r.message).toMatch(/not found/);
    }
  });
});
