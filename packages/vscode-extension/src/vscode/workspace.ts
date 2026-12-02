import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { type ContextService, gitignorePatterns, type WorkspaceRoot } from '@agent-bridge/context';
import type { Logger } from '@agent-bridge/server';
import * as vscode from 'vscode';
import type { WorkspaceInfo } from '../bridge.js';
import { createWorkspaceContextService, toRootPath } from '../context.js';

/** Local workspace folders as context roots. Non-file folders (virtual workspaces) are skipped. */
export function workspaceInfo(): WorkspaceInfo {
  const roots: WorkspaceRoot[] = [];
  const names = new Set<string>();
  for (const folder of vscode.workspace.workspaceFolders ?? []) {
    if (folder.uri.scheme !== 'file') continue;
    let name = folder.name;
    for (let i = 2; names.has(name); i++) name = `${folder.name}-${i}`;
    names.add(name);
    roots.push({ name, path: folder.uri.fsPath });
  }
  return { trusted: vscode.workspace.isTrusted, roots };
}

/** Glob keys set to `true` in `files.exclude` and `search.exclude` (conditional `when` entries skipped). */
function excludeGlobs(): string[] {
  const out = new Set<string>();
  for (const section of ['files', 'search']) {
    const map = vscode.workspace.getConfiguration(section).get<Record<string, unknown>>('exclude');
    for (const [glob, on] of Object.entries(map ?? {})) if (on === true) out.add(glob);
  }
  return [...out];
}

async function readGitignore(root: WorkspaceRoot, log: Logger): Promise<string[]> {
  try {
    return gitignorePatterns(await readFile(join(root.path, '.gitignore'), 'utf8'));
  } catch (e) {
    if ((e as { code?: unknown }).code !== 'ENOENT')
      log.warn('cannot read .gitignore', { error: e });
    return [];
  }
}

/**
 * Context backed by the editor: search via `findFiles` (with `files.exclude` + `search.exclude`), and
 * root `.gitignore` patterns plus those globs added to the host-side ignore rules for reads too.
 */
export async function createVscodeContext(
  roots: readonly WorkspaceRoot[],
  log: Logger,
): Promise<ContextService> {
  const excludes = excludeGlobs();
  const gitignores = (await Promise.all(roots.map((r) => readGitignore(r, log)))).flat();
  const multi = roots.length > 1;
  const exclude = excludes.length > 0 ? `{${excludes.join(',')}}` : null;
  return createWorkspaceContextService({
    roots,
    ignore: [...gitignores, ...excludes],
    listFiles: async (max) => {
      const uris = await vscode.workspace.findFiles('**/*', exclude, max);
      const out: string[] = [];
      for (const uri of uris) {
        const rel = uri.scheme === 'file' ? toRootPath(roots, uri.fsPath, multi) : undefined;
        if (rel !== undefined) out.push(rel);
      }
      return out;
    },
  });
}
