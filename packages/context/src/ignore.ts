/**
 * Paths the host never reads or lists, whatever the client asks for: VCS internals, dependencies and
 * common secret files. Matched case-insensitively (case-insensitive file systems would otherwise leak).
 */
export const DEFAULT_IGNORE: readonly string[] = [
  '.git',
  '.hg',
  '.svn',
  'node_modules',
  '.DS_Store',
  '.env',
  '.env.*',
  '*.pem',
  '*.key',
  '*.p12',
  '*.pfx',
  'id_rsa*',
  'id_dsa*',
  'id_ecdsa*',
  'id_ed25519*',
  '.npmrc',
  '.netrc',
  '.pypirc',
];

/** True when a workspace-relative path (`/`-separated) is ignored. */
export type IgnoreMatcher = (relPath: string) => boolean;

/**
 * Small gitignore-like matcher (no negation, no ignore files):
 * - a pattern without `/` (e.g. `*.pem`, `node_modules`) matches any single path segment;
 * - a pattern with `/` (e.g. `build/out`, `src/**\/gen`) is anchored at the root;
 * - `*` and `?` stay within a segment, `**` crosses segments; a trailing `/` is ignored;
 * - a match on a directory ignores everything below it.
 */
export function createIgnoreMatcher(patterns: readonly string[]): IgnoreMatcher {
  const segment: RegExp[] = [];
  const anchored: RegExp[] = [];
  for (const raw of patterns) {
    const pattern = raw.trim().replace(/^\/+|\/+$/g, '');
    if (pattern === '' || pattern.startsWith('#')) continue;
    (raw.trim().replace(/\/+$/, '').includes('/') ? anchored : segment).push(globToRegExp(pattern));
  }
  return (relPath) => {
    const segs = relPath.split(/[\\/]/).filter((s) => s !== '' && s !== '.');
    if (segs.some((s) => segment.some((re) => re.test(s)))) return true;
    for (let i = 1; i <= segs.length; i++) {
      const prefix = segs.slice(0, i).join('/');
      if (anchored.some((re) => re.test(prefix))) return true;
    }
    return false;
  };
}

function globToRegExp(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob.charAt(i);
    if (c === '*' && glob.charAt(i + 1) === '*') {
      i++;
      if (glob.charAt(i + 1) === '/') {
        i++;
        re += '(?:.*/)?';
      } else re += '.*';
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`, 'i');
}

/**
 * Patterns from a `.gitignore` file for `createIgnoreMatcher`. Negations (`!x`) are dropped, so a
 * re-included file stays ignored: the host errs on hiding too much, never too little.
 */
export function gitignorePatterns(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/(?<!\\)\s+$/, '');
    if (line === '' || line.startsWith('#') || line.startsWith('!')) continue;
    out.push(line.replace(/^\\([#!])/, '$1'));
  }
  return out;
}
