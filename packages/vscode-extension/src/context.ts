import { isAbsolute, relative, sep } from 'node:path';
import {
  type ContextService,
  createFsContextService,
  createIgnoreMatcher,
  DEFAULT_IGNORE,
  rankPaths,
  type WorkspaceRoot,
} from '@agent-bridge/context';

/**
 * Workspace files, workspace-relative (`root/rest` when there are several roots), honouring the
 * editor's excludes. Backed by `vscode.workspace.findFiles` in the extension.
 */
type ListFiles = (maxResults: number) => Promise<string[]>;

export interface WorkspaceContextOptions {
  roots: readonly WorkspaceRoot[];
  listFiles: ListFiles;
  /** Extra ignore patterns (root `.gitignore`s, `files.exclude`), on top of `DEFAULT_IGNORE`. */
  ignore?: readonly string[];
  /** Files listed per search. Default 20 000. */
  maxFiles?: number;
  /** How long a file listing is reused while the user types. Default 5 s. */
  cacheMs?: number;
  now?: () => number;
}

/**
 * `ContextService` for VS Code: search uses the editor's file index (so `files.exclude`/`search.exclude`
 * apply), reads go through the fs service so every hard-rule-5 check (realpath confinement, ignore,
 * binary, size) stays in one place. Ignore rules apply to search results too.
 */
export function createWorkspaceContextService(opts: WorkspaceContextOptions): ContextService {
  const ignore = opts.ignore ?? [];
  const fs = createFsContextService({ roots: opts.roots, ignore });
  const ignored = createIgnoreMatcher([...DEFAULT_IGNORE, ...ignore]);
  const multi = opts.roots.length > 1;
  const maxFiles = opts.maxFiles ?? 20_000;
  const cacheMs = opts.cacheMs ?? 5_000;
  const now = opts.now ?? Date.now;
  let cache: { at: number; files: Promise<string[]> } | undefined;

  /** Ignore rules apply to the path inside its root. */
  const inRoot = (path: string): string => (multi ? path.slice(path.indexOf('/') + 1) : path);

  function files(): Promise<string[]> {
    if (!cache || now() - cache.at > cacheMs) {
      const listed = opts
        .listFiles(maxFiles)
        .then((all) => all.map((p) => p.replace(/\\/g, '/')).filter((p) => !ignored(inRoot(p))));
      cache = { at: now(), files: listed };
      listed.catch(() => {
        if (cache?.files === listed) cache = undefined;
      });
    }
    return cache.files;
  }

  return {
    resolve: (refs) => fs.resolve(refs),
    async search(query, limit) {
      return rankPaths(await files(), query, limit);
    },
  };
}

/** `root/rest` (or `rest` with one root) for the innermost root containing `abs`. */
export function toRootPath(
  roots: readonly WorkspaceRoot[],
  abs: string,
  multi: boolean,
): string | undefined {
  let best: { root: WorkspaceRoot; rel: string } | undefined;
  for (const root of roots) {
    const rel = relative(root.path, abs);
    if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) continue;
    if (!best || root.path.length > best.root.path.length) best = { root, rel };
  }
  if (!best) return undefined;
  const posix = best.rel.split(sep).join('/');
  return multi ? `${best.root.name}/${posix}` : posix;
}
