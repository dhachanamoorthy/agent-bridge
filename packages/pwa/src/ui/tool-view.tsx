import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { Icon } from './icon.js';

/** Output longer than this many lines is collapsed behind "Show all". */
const MAX_LINES = 20;
const MAX_JSON_CHARS = 4000;

export function preview(data: unknown, max = MAX_JSON_CHARS): string {
  let text: string;
  try {
    text = JSON.stringify(data, null, 2) ?? String(data);
  } catch {
    text = String(data);
  }
  return text.length > max ? `${text.slice(0, max)}\n…` : text;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined =>
  typeof v === 'string' && v.length > 0 ? v : undefined;

/** Keys a recognised shape already shows; the rest are listed as plain key/value pairs. */
const SHOWN = new Set([
  'command',
  'description',
  'file_path',
  'path',
  'notebook_path',
  'old_string',
  'new_string',
  'content',
  'pattern',
  'query',
  'url',
]);

/**
 * A tool's input, formatted by its *shape* (a `command` string reads as a shell line, `old_string` /
 * `new_string` as a small diff, a `path` as a file, a `pattern` as a search), never by agent or tool
 * name. Anything else is shown as JSON.
 */
export function ToolInput({ input }: { input: unknown }) {
  if (!isRecord(input)) return <pre class="card-body tool-json">{preview(input)}</pre>;
  const command = str(input.command);
  const path = str(input.file_path) ?? str(input.path) ?? str(input.notebook_path);
  const pattern = str(input.pattern) ?? str(input.query);
  const url = str(input.url);
  const oldText = typeof input.old_string === 'string' ? input.old_string : undefined;
  const newText = typeof input.new_string === 'string' ? input.new_string : undefined;
  const content = str(input.content);
  const known = command ?? path ?? pattern ?? url;
  if (known === undefined && oldText === undefined) {
    return <pre class="card-body tool-json">{preview(input)}</pre>;
  }
  const rest = Object.entries(input).filter(([k, v]) => !SHOWN.has(k) && v !== undefined);
  const description = str(input.description);
  return (
    <div class="tool-input">
      {description && <p class="tool-desc">{description}</p>}
      {command && (
        <pre class="term">
          <span class="term-prompt" aria-hidden="true">
            ${' '}
          </span>
          {command}
        </pre>
      )}
      {(path || pattern || url) && (
        <p class="tool-tags">
          {path && (
            <span class="tag tag-file">
              <Icon name="file" size={12} />
              {path}
            </span>
          )}
          {pattern && (
            <span class="tag">
              <Icon name="search" size={12} />
              {pattern}
            </span>
          )}
          {url && (
            <span class="tag">
              <Icon name="link" size={12} />
              {url}
            </span>
          )}
        </p>
      )}
      {(oldText !== undefined || newText !== undefined) && (
        <MiniDiff oldText={oldText ?? ''} newText={newText ?? ''} />
      )}
      {content && <Output text={content} label="content" />}
      {rest.length > 0 && (
        <dl class="tool-args">
          {rest.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{typeof v === 'string' ? v : preview(v, 400)}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

/** Replaced text shown as removed lines then added lines. */
function MiniDiff({ oldText, newText }: { oldText: string; newText: string }) {
  const lines = [
    ...(oldText ? oldText.split('\n').map((l) => ({ kind: 'del' as const, text: l })) : []),
    ...(newText ? newText.split('\n').map((l) => ({ kind: 'add' as const, text: l })) : []),
  ];
  return (
    <Collapsible count={lines.length}>
      {(all) => (
        <div class="diff diff-mini">
          {(all ? lines : lines.slice(0, MAX_LINES)).map((l, i) => (
            <div key={i} class={`diff-line diff-${l.kind}`}>
              <span class="diff-sign">{l.kind === 'add' ? '+' : '-'}</span>
              <span class="diff-text">{l.text}</span>
            </div>
          ))}
        </div>
      )}
    </Collapsible>
  );
}

/** Tool output (or file content), collapsed after MAX_LINES lines. */
export function Output(props: { text: string; label?: string; failed?: boolean }) {
  const lines = props.text.split('\n');
  return (
    <Collapsible count={lines.length}>
      {(all) => (
        <pre class={`card-body tool-output${props.failed ? ' is-failed' : ''}`} title={props.label}>
          {all ? props.text : lines.slice(0, MAX_LINES).join('\n')}
        </pre>
      )}
    </Collapsible>
  );
}

function Collapsible(props: { count: number; children: (all: boolean) => ComponentChildren }) {
  const [all, setAll] = useState(false);
  const long = props.count > MAX_LINES;
  return (
    <>
      {props.children(all || !long)}
      {long && (
        <button type="button" class="btn btn-link" onClick={() => setAll(!all)}>
          {all ? 'Show less' : `Show all ${props.count} lines`}
        </button>
      )}
    </>
  );
}
