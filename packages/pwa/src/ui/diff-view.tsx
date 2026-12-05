import type { EventData } from '@agent-bridge/protocol';
import { useState } from 'preact/hooks';
import { Icon } from './icon.js';

type Diff = EventData<'diff'>;

/** Lines shown before "Show all". */
const MAX_ROWS = 40;

const isInt = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;

/** Local shape check: `diff` items carry the payload as `unknown`. */
export function isDiff(data: unknown): data is Diff {
  if (typeof data !== 'object' || data === null) return false;
  const d = data as Record<string, unknown>;
  return (
    typeof d.path === 'string' &&
    Array.isArray(d.hunks) &&
    d.hunks.every((h: unknown) => {
      if (typeof h !== 'object' || h === null) return false;
      const x = h as Record<string, unknown>;
      return (
        isInt(x.oldStart) &&
        isInt(x.oldLines) &&
        isInt(x.newStart) &&
        isInt(x.newLines) &&
        Array.isArray(x.lines) &&
        x.lines.every((l) => typeof l === 'string')
      );
    })
  );
}

type Row =
  | { kind: 'hunk'; text: string }
  | { kind: 'add' | 'del' | 'ctx' | 'meta'; text: string; old?: number; new?: number };

function diffRows(diff: Diff): { rows: Row[]; added: number; removed: number } {
  const rows: Row[] = [];
  let added = 0;
  let removed = 0;
  for (const h of diff.hunks) {
    rows.push({
      kind: 'hunk',
      text: `@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`,
    });
    let o = h.oldStart;
    let n = h.newStart;
    for (const line of h.lines) {
      const sign = line[0];
      const text = line.slice(1);
      if (sign === '+') {
        rows.push({ kind: 'add', text, new: n++ });
        added++;
      } else if (sign === '-') {
        rows.push({ kind: 'del', text, old: o++ });
        removed++;
      } else if (sign === '\\') {
        rows.push({ kind: 'meta', text: line });
      } else {
        rows.push({ kind: 'ctx', text, old: o++, new: n++ });
      }
    }
  }
  return { rows, added, removed };
}

const SIGN = { add: '+', del: '-', ctx: ' ', meta: '' } as const;

/** A file change in the style of an editor's inline diff: path, +/- counts, hunks with line numbers. */
export function DiffView({ diff }: { diff: Diff }) {
  const [all, setAll] = useState(false);
  const { rows, added, removed } = diffRows(diff);
  const shown = all ? rows : rows.slice(0, MAX_ROWS);
  return (
    <details class="card card-diff" open>
      <summary>
        <Icon name="chevron" class="card-chev" />
        <Icon name="diff" class="card-icon" />
        <span class="card-title diff-path">{diff.path}</span>
        <span class="diff-stat">
          <span class="diff-stat-add">+{added}</span>
          <span class="diff-stat-del">−{removed}</span>
        </span>
      </summary>
      <div class="diff">
        {shown.map((r, i) =>
          r.kind === 'hunk' ? (
            <div key={i} class="diff-line diff-hunk">
              {r.text}
            </div>
          ) : (
            <div key={i} class={`diff-line diff-${r.kind}`}>
              <span class="diff-ln" aria-hidden="true">
                {r.old ?? ''}
              </span>
              <span class="diff-ln" aria-hidden="true">
                {r.new ?? ''}
              </span>
              <span class="diff-sign">{SIGN[r.kind]}</span>
              <span class="diff-text">{r.text}</span>
            </div>
          ),
        )}
      </div>
      {rows.length > MAX_ROWS && (
        <button type="button" class="btn btn-link" onClick={() => setAll(!all)}>
          {all ? 'Show less' : `Show all ${rows.length} lines`}
        </button>
      )}
    </details>
  );
}
