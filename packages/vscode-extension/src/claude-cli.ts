import { delimiter as posixDelimiter } from 'node:path/posix';
import { delimiter as winDelimiter } from 'node:path/win32';

export interface FindClaudeInput {
  /** `agentBridge.claudeCodePath`; when set, it is the only candidate. */
  configured?: string;
  /** The extension host's `PATH`. */
  path: string | undefined;
  platform: NodeJS.Platform;
  home: string;
  /** True when `file` exists and can be executed. */
  isExecutable(file: string): boolean;
}

export type FindClaudeResult =
  | { ok: true; path: string }
  | { ok: false; message: string; searched: string[] };

/**
 * Where the native installer, npm and Homebrew put `claude`. VS Code started from the macOS Dock
 * or a desktop launcher often lacks the shell's PATH, so these are tried after PATH.
 */
function wellKnown(platform: NodeJS.Platform, home: string): string[] {
  if (platform === 'win32') {
    return [`${home}\\.local\\bin\\claude.exe`, `${home}\\.claude\\local\\claude.exe`];
  }
  return [
    `${home}/.local/bin/claude`,
    `${home}/.claude/local/claude`,
    '/opt/homebrew/bin/claude',
    '/usr/local/bin/claude',
    '/usr/bin/claude',
  ];
}

/**
 * Locate the Claude Code CLI the bundled adapter drives (the SDK's own per-platform binary is
 * not shipped in the .vsix). On Windows only `claude.exe` is accepted: npm's `.cmd` shim cannot
 * be spawned without a shell.
 */
export function findClaudeExecutable(input: FindClaudeInput): FindClaudeResult {
  const { configured, platform, home, isExecutable } = input;
  if (configured) {
    return isExecutable(configured)
      ? { ok: true, path: configured }
      : {
          ok: false,
          message: `agentBridge.claudeCodePath (${configured}) is not an executable file.`,
          searched: [configured],
        };
  }
  const win = platform === 'win32';
  const sep = win ? '\\' : '/';
  const name = win ? 'claude.exe' : 'claude';
  const dirs = (input.path ?? '')
    .split(win ? winDelimiter : posixDelimiter)
    .filter((d) => d !== '');
  const candidates = [
    ...dirs.map((d) => (d.endsWith(sep) ? `${d}${name}` : `${d}${sep}${name}`)),
    ...wellKnown(platform, home),
  ];
  const unique = [...new Set(candidates)];
  const found = unique.find((c) => isExecutable(c));
  if (found) return { ok: true, path: found };
  return {
    ok: false,
    message:
      'Claude Code CLI (`claude`) not found. Install it (https://code.claude.com/docs) or set agentBridge.claudeCodePath.',
    searched: unique,
  };
}
