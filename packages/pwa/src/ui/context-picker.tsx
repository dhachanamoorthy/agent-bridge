import type { ContextRef } from '@agent-bridge/protocol';
import { useEffect, useState } from 'preact/hooks';
import { Icon } from './icon.js';
import { Sheet } from './sheet.js';

const DEBOUNCE_MS = 150;
const RESULT_LIMIT = 50;

/** Search the host's workspace by path. Returns paths only (the phone never downloads files). */
export type FileSearch = (query: string, limit: number) => Promise<string[]>;

/** `src/a.ts:10-20` or `src/a.ts:10` -> range reference; anything else -> undefined. */
export function parseRange(input: string): ContextRef | undefined {
  const m = input.trim().match(/^(.+?):(\d+)(?:-(\d+))?$/);
  if (!m?.[1] || !m[2]) return undefined;
  const startLine = Number(m[2]);
  const endLine = m[3] ? Number(m[3]) : startLine;
  if (startLine < 1 || endLine < startLine) return undefined;
  return { kind: 'range', path: m[1], startLine, endLine };
}

export function refLabel(ref: ContextRef): string {
  if (ref.kind === 'file') return ref.path;
  return ref.startLine === ref.endLine
    ? `${ref.path}:${ref.startLine}`
    : `${ref.path}:${ref.startLine}-${ref.endLine}`;
}

/**
 * Bottom sheet: search workspace files (debounced `files.search`), recent picks when the query is empty.
 * Tapping a path toggles it as a context reference; typing `path:10-20` offers a line range.
 */
export function ContextPicker(props: {
  open: boolean;
  onClose(): void;
  search: FileSearch;
  recent: string[];
  selected: ContextRef[];
  onToggle(ref: ContextRef): void;
}) {
  const { open, search } = props;
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<string[] | undefined>();
  const [loading, setLoading] = useState(false);

  const range = parseRange(query);
  const term = (range?.path ?? query).trim();

  useEffect(() => {
    if (!open || term === '') {
      setResults(undefined);
      setLoading(false);
      return;
    }
    let live = true;
    setLoading(true);
    const timer = setTimeout(() => {
      search(term, RESULT_LIMIT).then(
        (files) => {
          if (!live) return;
          setResults(files);
          setLoading(false);
        },
        () => {
          if (live) setLoading(false);
        },
      );
    }, DEBOUNCE_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [open, term, search]);

  const close = () => {
    setQuery('');
    props.onClose();
  };
  const chosen = new Set(props.selected.map(refLabel));
  const paths = term === '' ? props.recent : (results ?? []);
  const refFor = (path: string): ContextRef =>
    range ? { ...range, path } : { kind: 'file', path };

  return (
    <Sheet open={open} onClose={close} label="Add context">
      <div class="sheet-head">
        <h2 id="picker-title">Add context</h2>
        <button type="button" class="btn btn-primary" onClick={close}>
          Done
        </button>
      </div>
      <label class="sr-only" for="picker-query">
        Search files
      </label>
      <input
        id="picker-query"
        class="input-search"
        type="search"
        autoComplete="off"
        autoCapitalize="off"
        spellcheck={false}
        placeholder="Search files, or path:10-20"
        value={query}
        onInput={(e) => setQuery(e.currentTarget.value)}
      />
      <p class="card-hint" aria-live="polite">
        {term === ''
          ? props.recent.length > 0
            ? 'Recent'
            : 'Type to search your workspace.'
          : loading
            ? 'Searching…'
            : paths.length === 0
              ? 'No matching files.'
              : `${paths.length} file${paths.length === 1 ? '' : 's'}`}
      </p>
      <ul class="list picker-list">
        {paths.map((path) => {
          const ref = refFor(path);
          const on = chosen.has(refLabel(ref));
          return (
            <li key={path}>
              <button
                type="button"
                class={`btn btn-row picker-item${on ? ' is-on' : ''}`}
                aria-pressed={on}
                onClick={() => props.onToggle(ref)}
              >
                <span class="picker-check">
                  <Icon name={on ? 'check' : 'plus'} size={14} />
                </span>
                <span class="picker-path">{refLabel(ref)}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </Sheet>
  );
}
