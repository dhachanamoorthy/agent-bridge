import type { ContextRef } from '@agent-bridge/protocol';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import {
  type KeyValueStore,
  loadDraft,
  loadRecentFiles,
  rememberFiles,
  saveDraft,
} from '../state/persist.js';
import { ContextPicker, type FileSearch, refLabel } from './context-picker.js';
import type { ControlSet } from './controls.js';

const MAX_HEIGHT_PX = 200;

/**
 * Multiline prompt input with context chips. The draft (text + references) is kept per session across
 * reloads and cleared only once the host accepts the prompt. Ctrl/⌘+Enter sends.
 */
export function Composer(props: {
  controls: ControlSet;
  /** Drafts are saved under this key; omit to keep the draft in memory only. */
  draftKey?: string;
  storage?: KeyValueStore;
  onSend(text: string, context: ContextRef[]): Promise<boolean>;
  onStop(): void;
  search?: FileSearch;
}) {
  const { controls, storage, draftKey } = props;
  const [draft, setDraft] = useState(() =>
    storage && draftKey ? loadDraft(storage, draftKey) : { text: '', context: [] },
  );
  const [sending, setSending] = useState(false);
  const [picking, setPicking] = useState(false);
  const [recent, setRecent] = useState(() => (storage ? loadRecentFiles(storage) : []));
  const input = useRef<HTMLTextAreaElement>(null);
  const canSend = controls.send && !sending && draft.text.trim().length > 0;

  useEffect(() => {
    if (storage && draftKey) saveDraft(storage, draftKey, draft);
  }, [storage, draftKey, draft]);

  // Grow with the content up to a cap, then scroll inside the textarea.
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = 'auto';
    if (el.scrollHeight > 0) el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT_PX)}px`;
  }, [draft.text]);

  const submit = async (e?: Event) => {
    e?.preventDefault();
    if (!canSend) return;
    setSending(true);
    try {
      if (await props.onSend(draft.text, draft.context)) {
        if (storage && draft.context.length > 0) {
          setRecent(
            rememberFiles(
              storage,
              draft.context.map((c) => c.path),
            ),
          );
        }
        setDraft({ text: '', context: [] });
      }
    } finally {
      setSending(false);
    }
  };

  const toggle = (ref: ContextRef) => {
    const label = refLabel(ref);
    setDraft((d) =>
      d.context.some((c) => refLabel(c) === label)
        ? { ...d, context: d.context.filter((c) => refLabel(c) !== label) }
        : { ...d, context: [...d.context, ref] },
    );
  };

  return (
    <>
      <form class="composer" onSubmit={submit} aria-label="Message composer">
        {draft.context.length > 0 && (
          <ul class="chips" aria-label="Attached context">
            {draft.context.map((ref) => (
              <li key={refLabel(ref)} class="chip">
                <span class="chip-label" title={refLabel(ref)}>
                  {refLabel(ref)}
                </span>
                <button
                  type="button"
                  class="chip-remove"
                  aria-label={`Remove ${refLabel(ref)}`}
                  onClick={() => toggle(ref)}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}
        <div class="composer-row">
          {props.search && (
            <button
              type="button"
              class="btn btn-icon"
              aria-label="Add context"
              aria-haspopup="dialog"
              disabled={!controls.context}
              onClick={() => setPicking(true)}
            >
              +
            </button>
          )}
          <label class="sr-only" for="prompt">
            Message
          </label>
          <textarea
            id="prompt"
            ref={input}
            rows={1}
            value={draft.text}
            placeholder="Ask the agent…"
            onInput={(e) => {
              const text = e.currentTarget.value;
              setDraft((d) => ({ ...d, text }));
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void submit(e);
            }}
          />
          {controls.stop ? (
            <button type="button" class="btn btn-stop" onClick={() => props.onStop()}>
              Stop
            </button>
          ) : (
            <button type="submit" class="btn btn-primary" disabled={!canSend} aria-busy={sending}>
              {sending ? 'Sending…' : 'Send'}
            </button>
          )}
        </div>
      </form>
      {props.search && (
        <ContextPicker
          open={picking}
          onClose={() => setPicking(false)}
          search={props.search}
          recent={recent}
          selected={draft.context}
          onToggle={toggle}
        />
      )}
    </>
  );
}
