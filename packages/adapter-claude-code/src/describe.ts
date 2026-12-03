import { isAbsolute, relative } from 'node:path';

/** Longest tool output or permission detail forwarded to the phone. */
const MAX_TEXT = 8000;

export function clip(text: string, max = MAX_TEXT): string {
  return text.length <= max ? text : `${text.slice(0, max)}\n… (${text.length - max} more chars)`;
}

function str(input: Record<string, unknown>, key: string): string | undefined {
  const v = input[key];
  return typeof v === 'string' && v !== '' ? v : undefined;
}

/** Workspace-relative when inside `cwd`, else unchanged. */
function shortPath(path: string, cwd: string): string {
  if (!isAbsolute(path)) return path;
  const rel = relative(cwd, path);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel) ? rel : path;
}

const ACTIONS: Record<string, string> = {
  Bash: 'Run shell command',
  Edit: 'Edit file',
  MultiEdit: 'Edit file',
  Write: 'Write file',
  NotebookEdit: 'Edit notebook',
  Read: 'Read file',
  WebFetch: 'Fetch URL',
  WebSearch: 'Search the web',
};

/** Short verb phrase for a permission card, e.g. "Run shell command". */
export function toolAction(name: string): string {
  return ACTIONS[name] ?? `Use ${name}`;
}

/** The most telling input field of a known tool, else undefined. */
function keyDetail(name: string, input: Record<string, unknown>, cwd: string): string | undefined {
  const path = str(input, 'file_path') ?? str(input, 'notebook_path') ?? str(input, 'path');
  switch (name) {
    case 'Bash':
      return str(input, 'command');
    case 'Read':
    case 'Write':
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return path === undefined ? undefined : shortPath(path, cwd);
    case 'Glob':
    case 'Grep': {
      const pattern = str(input, 'pattern');
      if (pattern === undefined) return undefined;
      return path === undefined ? pattern : `${pattern} in ${shortPath(path, cwd)}`;
    }
    case 'WebFetch':
      return str(input, 'url');
    case 'WebSearch':
      return str(input, 'query');
    case 'Task':
    case 'Agent':
      return str(input, 'description');
    case 'TodoWrite':
      return 'Update todo list';
    default:
      return undefined;
  }
}

/** One-liner for a tool card, e.g. "Read src/app.ts" or "Bash: npm test". */
export function toolSummary(name: string, input: Record<string, unknown>, cwd: string): string {
  const detail = keyDetail(name, input, cwd);
  if (detail === undefined) return name;
  const firstLine = detail.split('\n', 1)[0] ?? '';
  const line = firstLine.length > 120 ? `${firstLine.slice(0, 120)}…` : firstLine;
  return `${name}: ${line}${firstLine !== detail ? ' …' : ''}`;
}

/** Full detail for a permission card: the command, path or (for unknown tools) the JSON input. */
export function permissionDetail(
  name: string,
  input: Record<string, unknown>,
  cwd: string,
): string {
  const detail = keyDetail(name, input, cwd);
  if (detail !== undefined && name !== 'TodoWrite') return clip(detail);
  return clip(JSON.stringify(input, null, 2));
}

/** Text of a tool_result block's content (string or text blocks). */
export function resultText(content: unknown): string | undefined {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return undefined;
  const parts: string[] = [];
  for (const block of content) {
    if (block && typeof block === 'object' && 'type' in block && block.type === 'text') {
      const text = (block as { text?: unknown }).text;
      if (typeof text === 'string') parts.push(text);
    }
  }
  return parts.length > 0 ? parts.join('\n') : undefined;
}
