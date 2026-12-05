import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Project instruction files, in the order Claude Code reads them. Only their text is used: the
 * project's settings files (permissions, hooks, MCP servers) are never loaded (ADR 0010).
 */
const FILES = ['CLAUDE.md', '.claude/CLAUDE.md', 'CLAUDE.local.md'] as const;

/** Per-file cap; a larger file is cut and says so. */
const MAX_CHARS = 40_000;

async function readText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8');
  } catch {
    return undefined; // Missing or unreadable: nothing to add.
  }
}

/**
 * The workspace root's CLAUDE.md files as text to append to the system prompt, or undefined when
 * there are none. `@path` imports and CLAUDE.md files in parent or child folders are not followed.
 */
export async function projectInstructions(cwd: string): Promise<string | undefined> {
  const parts: string[] = [];
  for (const file of FILES) {
    const text = (await readText(join(cwd, file)))?.trim();
    if (!text) continue;
    const body =
      text.length > MAX_CHARS
        ? `${text.slice(0, MAX_CHARS)}\n… (${text.length - MAX_CHARS} more chars not loaded)`
        : text;
    parts.push(`Contents of ${file} (project instructions):\n\n${body}`);
  }
  return parts.length > 0 ? parts.join('\n\n') : undefined;
}
