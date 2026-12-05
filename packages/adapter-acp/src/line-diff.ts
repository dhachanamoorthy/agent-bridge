import type { EventData } from '@agent-bridge/protocol';

export type Hunk = EventData<'diff'>['hunks'][number];

/** Unchanged lines kept around each change, as in `diff -u`. */
const CONTEXT = 3;

/** Above this many cells the middle section is shown as one replace instead of an exact diff. */
const MAX_CELLS = 2_000_000;

/** A diff with more lines than this is not sent (the tool result still summarizes the edit). */
export const MAX_DIFF_LINES = 3000;

type Op = { sign: ' ' | '-' | '+'; text: string };

/** File text as lines; a trailing newline does not make an extra empty line. */
export function splitLines(text: string): string[] {
  if (text === '') return [];
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

/** Exact edit script for the changed middle (LCS); one replace when it would be too large. */
function middleOps(a: readonly string[], b: readonly string[]): Op[] {
  const n = a.length;
  const m = b.length;
  if (n === 0 || m === 0 || n * m > MAX_CELLS) {
    return [
      ...a.map((text): Op => ({ sign: '-', text })),
      ...b.map((text): Op => ({ sign: '+', text })),
    ];
  }
  // lcs[i * (m + 1) + j] = LCS length of a[i..] and b[j..].
  const w = m + 1;
  const lcs = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i * w + j] =
        a[i] === b[j]
          ? (lcs[(i + 1) * w + j + 1] ?? 0) + 1
          : Math.max(lcs[(i + 1) * w + j] ?? 0, lcs[i * w + j + 1] ?? 0);
    }
  }
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    const ai = a[i] as string;
    if (ai === b[j]) {
      ops.push({ sign: ' ', text: ai });
      i++;
      j++;
    } else if ((lcs[(i + 1) * w + j] ?? 0) >= (lcs[i * w + j + 1] ?? 0)) {
      ops.push({ sign: '-', text: ai });
      i++;
    } else {
      ops.push({ sign: '+', text: b[j] as string });
      j++;
    }
  }
  for (; i < n; i++) ops.push({ sign: '-', text: a[i] as string });
  for (; j < m; j++) ops.push({ sign: '+', text: b[j] as string });
  return ops;
}

/** The whole-file edit script: common prefix and suffix are matched first, then the middle. */
function editScript(a: readonly string[], b: readonly string[]): Op[] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  return [
    ...a.slice(0, start).map((text): Op => ({ sign: ' ', text })),
    ...middleOps(a.slice(start, endA), b.slice(start, endB)),
    ...a.slice(endA).map((text): Op => ({ sign: ' ', text })),
  ];
}

/**
 * Unified-diff hunks (`diff -u` numbering: 1-based starts, a start of 0 for an empty side) from old to
 * new text. `oldText` null/undefined means a new file. Returns undefined when nothing changed or the
 * diff is larger than `MAX_DIFF_LINES`.
 */
export function diffHunks(oldText: string | null | undefined, newText: string): Hunk[] | undefined {
  const ops = editScript(splitLines(oldText ?? ''), splitLines(newText));
  const changed = ops.flatMap((op, i) => (op.sign === ' ' ? [] : [i]));
  if (changed.length === 0) return undefined;

  // Group changes whose context windows touch into one hunk.
  const ranges: [number, number][] = [];
  for (const i of changed) {
    const last = ranges.at(-1);
    if (last && i - last[1] <= 2 * CONTEXT + 1) last[1] = i;
    else ranges.push([i, i]);
  }

  // Line numbers before each op.
  const oldAt: number[] = [];
  const newAt: number[] = [];
  let o = 1;
  let n = 1;
  for (const op of ops) {
    oldAt.push(o);
    newAt.push(n);
    if (op.sign !== '+') o++;
    if (op.sign !== '-') n++;
  }

  const hunks: Hunk[] = [];
  let total = 0;
  for (const [first, last] of ranges) {
    const from = Math.max(0, first - CONTEXT);
    const to = Math.min(ops.length - 1, last + CONTEXT);
    const slice = ops.slice(from, to + 1);
    const oldLines = slice.filter((op) => op.sign !== '+').length;
    const newLines = slice.filter((op) => op.sign !== '-').length;
    const oldStart = oldAt[from] ?? 1;
    const newStart = newAt[from] ?? 1;
    hunks.push({
      oldStart: oldLines === 0 ? oldStart - 1 : oldStart,
      oldLines,
      newStart: newLines === 0 ? newStart - 1 : newStart,
      newLines,
      lines: slice.map((op) => `${op.sign}${op.text}`),
    });
    total += slice.length;
    if (total > MAX_DIFF_LINES) return undefined;
  }
  return hunks;
}
