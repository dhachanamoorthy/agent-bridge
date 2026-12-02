import type { Dirent } from 'node:fs';
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { basename, isAbsolute, relative, resolve, sep } from 'node:path';
import { ContextRef, type ResolvedContext } from '@agent-bridge/protocol';
import { createIgnoreMatcher, DEFAULT_IGNORE } from './ignore.js';

export interface WorkspaceRoot {
  /** Folder name; the first path segment selects the root when there are several. */
  name: string;
  /** Absolute path. */
  path: string;
}

/** Host-side context access (hard rule 5). Phase 6 adds a `vscode.workspace`-backed implementation. */
export interface ContextService {
  /** Read referenced files/ranges. Rejects the whole batch with a `ContextError` on the first bad ref. */
  resolve(refs: readonly ContextRef[]): Promise<ResolvedContext[]>;
  /** Workspace-relative file paths matching `query`, best first. */
  search(query: string, limit: number): Promise<string[]>;
}

export type ContextErrorCode =
  | 'invalid_path'
  | 'outside_workspace'
  | 'ignored'
  | 'not_found'
  | 'not_a_file'
  | 'too_large'
  | 'binary'
  | 'bad_range';

export class ContextError extends Error {
  constructor(
    readonly code: ContextErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'ContextError';
  }
}

export interface FsContextOptions {
  roots: readonly WorkspaceRoot[];
  /** Extra ignore patterns (see `createIgnoreMatcher`), added to `DEFAULT_IGNORE`. */
  ignore?: readonly string[];
  /** Per-file read limit. Default 1 MiB. */
  maxFileBytes?: number;
  /** Limit for one `resolve` batch. Default 2 MiB. */
  maxTotalBytes?: number;
  /** Directory entries visited per search before giving up. Default 20 000. */
  maxSearchEntries?: number;
}

const MIB = 1024 * 1024;

/** `ContextService` over the local file system, confined to `roots` (symlinks resolved). */
export function createFsContextService(opts: FsContextOptions): ContextService {
  if (opts.roots.length === 0) throw new Error('at least one workspace root is required');
  for (const root of opts.roots) {
    if (!isAbsolute(root.path)) throw new Error(`workspace root must be absolute: ${root.path}`);
  }
  if (new Set(opts.roots.map((r) => r.name)).size !== opts.roots.length) {
    throw new Error('workspace root names must be unique');
  }
  const roots = opts.roots.map((r) => ({ name: r.name, path: resolve(r.path) }));
  const ignored = createIgnoreMatcher([...DEFAULT_IGNORE, ...(opts.ignore ?? [])]);
  const maxFileBytes = opts.maxFileBytes ?? MIB;
  const maxTotalBytes = opts.maxTotalBytes ?? 2 * MIB;
  const maxEntries = opts.maxSearchEntries ?? 20_000;
  const multi = roots.length > 1;

  function locate(path: string): { root: WorkspaceRoot; rest: string } {
    const segs = path.split(/[\\/]/).filter((s) => s !== '' && s !== '.');
    const [first, ...rest] = segs;
    const single = roots[0];
    if (!multi && single) return { root: single, rest: segs.join('/') };
    const root = roots.find((r) => r.name === first);
    if (!root || rest.length === 0) throw new ContextError('not_found', `no such file: ${path}`);
    return { root, rest: rest.join('/') };
  }

  async function resolveOne(input: ContextRef): Promise<ResolvedContext> {
    const parsed = ContextRef.safeParse(input);
    if (!parsed.success) throw new ContextError('invalid_path', 'invalid context reference');
    const ref = parsed.data;
    const { root, rest } = locate(ref.path);
    if (ignored(rest)) throw new ContextError('ignored', `path is ignored: ${ref.path}`);
    const abs = resolve(root.path, rest);
    if (!isInside(root.path, abs)) throw outside(ref.path);

    let real: string;
    let rootReal: string;
    try {
      [real, rootReal] = await Promise.all([realpath(abs), realpath(root.path)]);
    } catch {
      throw new ContextError('not_found', `no such file: ${ref.path}`);
    }
    if (!isInside(rootReal, real)) throw outside(ref.path);
    if (ignored(toPosix(relative(rootReal, real)))) {
      throw new ContextError('ignored', `path is ignored: ${ref.path}`);
    }
    const info = await stat(real);
    if (!info.isFile()) throw new ContextError('not_a_file', `not a file: ${ref.path}`);
    if (info.size > maxFileBytes)
      throw new ContextError('too_large', `file too large: ${ref.path}`);
    const buf = await readFile(real);
    if (buf.includes(0)) throw new ContextError('binary', `binary file: ${ref.path}`);
    const text = buf.toString('utf8');
    if (ref.kind === 'file') return { ref, content: text };

    const lines = text.split(/\r?\n/);
    if (ref.startLine > lines.length) {
      throw new ContextError('bad_range', `${ref.path} has only ${lines.length} lines`);
    }
    return { ref, content: lines.slice(ref.startLine - 1, ref.endLine).join('\n') };
  }

  return {
    async resolve(refs) {
      const out: ResolvedContext[] = [];
      let total = 0;
      for (const ref of refs) {
        const resolved = await resolveOne(ref);
        total += Buffer.byteLength(resolved.content);
        if (total > maxTotalBytes) throw new ContextError('too_large', 'context too large');
        out.push(resolved);
      }
      return out;
    },

    async search(query, limit) {
      const found: string[] = [];
      let budget = maxEntries;
      for (const root of roots) {
        const queue: string[] = [''];
        for (let dir = queue.shift(); dir !== undefined && budget > 0; dir = queue.shift()) {
          let entries: Dirent[];
          try {
            entries = await readdir(resolve(root.path, dir), { withFileTypes: true });
          } catch {
            continue;
          }
          for (const entry of entries) {
            if (--budget < 0) break;
            const rel = dir === '' ? entry.name : `${dir}/${entry.name}`;
            if (ignored(rel)) continue;
            if (entry.isDirectory()) queue.push(rel);
            else if (entry.isFile()) {
              found.push(multi ? `${root.name}/${rel}` : rel);
            }
            // Symlinks are skipped: they may point outside the workspace.
          }
        }
      }
      return rankPaths(found, query, limit);
    },
  };
}

function outside(path: string): ContextError {
  return new ContextError('outside_workspace', `path is outside the workspace: ${path}`);
}

function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function toPosix(path: string): string {
  return path.split(sep).join('/');
}

/** Paths matching `query`, best tier first, then shorter, then alphabetical; at most `limit`. */
export function rankPaths(paths: Iterable<string>, query: string, limit: number): string[] {
  const found: { path: string; tier: number }[] = [];
  for (const path of paths) {
    const tier = matchTier(path, query);
    if (tier !== undefined) found.push({ path, tier });
  }
  found.sort(
    (a, b) => b.tier - a.tier || a.path.length - b.path.length || (a.path < b.path ? -1 : 1),
  );
  return found.slice(0, limit).map((f) => f.path);
}

/** Ranking tier for a path, or undefined when it does not match. Case-insensitive. */
export function matchTier(path: string, query: string): number | undefined {
  const q = query.trim().toLowerCase();
  if (q === '') return 0;
  const p = path.toLowerCase();
  const base = basename(p);
  if (base.startsWith(q)) return 4;
  if (base.includes(q)) return 3;
  if (p.includes(q)) return 2;
  let i = 0;
  for (const ch of p) if (ch === q[i]) i++;
  return i === q.length ? 1 : undefined;
}
