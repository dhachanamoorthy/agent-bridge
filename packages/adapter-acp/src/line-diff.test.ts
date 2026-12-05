import { describe, expect, it } from 'vitest';
import { diffHunks, type Hunk, MAX_DIFF_LINES, splitLines } from './line-diff.js';

/** Apply hunks to old lines (what a patch tool would do); throws if a hunk does not fit. */
function apply(oldLines: readonly string[], hunks: readonly Hunk[]): string[] {
  const out: string[] = [];
  let at = 0; // next old line index (0-based)
  for (const h of hunks) {
    const start = h.oldLines === 0 ? h.oldStart : h.oldStart - 1;
    out.push(...oldLines.slice(at, start));
    at = start;
    let olds = 0;
    let news = 0;
    for (const line of h.lines) {
      const sign = line[0];
      const text = line.slice(1);
      if (sign === '+') {
        out.push(text);
        news++;
      } else {
        if (oldLines[at] !== text) throw new Error(`mismatch at old line ${at + 1}`);
        if (sign === ' ') {
          out.push(text);
          news++;
        }
        at++;
        olds++;
      }
    }
    if (olds !== h.oldLines || news !== h.newLines) throw new Error('hunk header counts are wrong');
  }
  out.push(...oldLines.slice(at));
  return out;
}

/** Small deterministic PRNG so the fuzz cases are reproducible. */
function rng(seed: number): () => number {
  let s = seed;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

describe('splitLines', () => {
  it('ignores one trailing newline and accepts CRLF', () => {
    expect(splitLines('')).toEqual([]);
    expect(splitLines('a\nb\n')).toEqual(['a', 'b']);
    expect(splitLines('a\r\nb')).toEqual(['a', 'b']);
    expect(splitLines('\n')).toEqual(['']);
  });
});

describe('diffHunks', () => {
  it('is undefined when nothing changed', () => {
    expect(diffHunks('a\nb\n', 'a\nb\n')).toBeUndefined();
    expect(diffHunks(null, '')).toBeUndefined();
  });

  it('numbers a one-line change like diff -u, with three lines of context', () => {
    const old = ['1', '2', '3', '4', '5', '6', '7', '8', '9'].join('\n');
    const next = ['1', '2', '3', '4', 'five', '6', '7', '8', '9'].join('\n');
    expect(diffHunks(old, next)).toEqual([
      {
        oldStart: 2,
        oldLines: 7,
        newStart: 2,
        newLines: 7,
        lines: [' 2', ' 3', ' 4', '-5', '+five', ' 6', ' 7', ' 8'],
      },
    ]);
  });

  it('shows a new file as additions from line 1 (old start 0)', () => {
    expect(diffHunks(undefined, 'a\nb\n')).toEqual([
      { oldStart: 0, oldLines: 0, newStart: 1, newLines: 2, lines: ['+a', '+b'] },
    ]);
  });

  it('shows emptying a file as deletions (new start 0)', () => {
    expect(diffHunks('a\nb', '')).toEqual([
      { oldStart: 1, oldLines: 2, newStart: 0, newLines: 0, lines: ['-a', '-b'] },
    ]);
  });

  it('splits distant changes into separate hunks and merges close ones', () => {
    const old = Array.from({ length: 30 }, (_, i) => `l${i + 1}`);
    const far = [...old];
    far[1] = 'X';
    far[25] = 'Y';
    expect(diffHunks(old.join('\n'), far.join('\n'))).toHaveLength(2);
    const near = [...old];
    near[1] = 'X';
    near[8] = 'Y'; // 6 unchanged lines between: contexts touch
    expect(diffHunks(old.join('\n'), near.join('\n'))).toHaveLength(1);
  });

  it('produces hunks that turn the old text into the new text (fuzz)', () => {
    const next = rng(42);
    const words = ['a', 'b', 'c', 'd', 'e', ''];
    for (let round = 0; round < 2000; round++) {
      const oldLines = Array.from(
        { length: Math.floor(next() * 25) },
        () => words[Math.floor(next() * 6)] ?? 'a',
      );
      const newLines = [...oldLines];
      const edits = Math.floor(next() * 6);
      for (let k = 0; k < edits; k++) {
        const at = Math.floor(next() * (newLines.length + 1));
        const r = next();
        if (r < 0.33) newLines.splice(at, 1);
        else if (r < 0.66) newLines.splice(at, 0, `n${k}`);
        else newLines[at] = `m${k}`;
      }
      // Compare as files: a trailing newline ends the last line, it does not add an empty one.
      const oldText = oldLines.join('\n');
      const newText = newLines.join('\n');
      const hunks = diffHunks(oldText, newText);
      const before = splitLines(oldText);
      const patched = hunks ? apply(before, hunks) : before;
      expect(patched, `round ${round}`).toEqual(splitLines(newText));
    }
  });

  it('falls back to one replace for a huge middle, and refuses oversized diffs', () => {
    const big = (p: string, n: number) =>
      Array.from({ length: n }, (_, i) => `${p}${i}`).join('\n');
    // 1501 + 1501 changed lines is over MAX_DIFF_LINES: not sent.
    expect(diffHunks(big('a', 1501), big('b', 1501))).toBeUndefined();
    // 1450 x 1450 is over the exact-diff budget: one replace block, still correct.
    const ok = diffHunks(big('a', 1450), big('b', 1450));
    expect(ok).toHaveLength(1);
    expect(ok?.[0]?.lines.length).toBe(2900);
    expect(apply(splitLines(big('a', 1450)), ok ?? [])).toEqual(splitLines(big('b', 1450)));
    expect(MAX_DIFF_LINES).toBe(3000);
  });
});
