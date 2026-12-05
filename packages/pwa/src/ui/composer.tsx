import type { ContextRef } from '@agent-bridge/protocol';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import {
  type Draft,
  type KeyValueStore,
  loadDraft,
  loadRecentFiles,
  rememberFiles,
  saveDraft,
} from '../state/persist.js';
import { ContextPicker, type FileSearch, refLabel } from './context-picker.js';
import type { ControlSet } from './controls.js';
import { Icon } from './icon.js';

const MAX_HEIGHT_PX = 200;

/**
 * Multiline prompt input with context chips, in an editor-like box with a toolbar. The draft (text +
 * references) is kept per session across reloads. Sending clears it at once: the prompt shows in the
 * timeline straight away and, if the host rejects it, can be retried or edited from there.
 *
 * Keys: Ctrl/⌘+Enter sends everywhere; with a fine pointer (keyboard and mouse) Enter sends and
 * Shift+Enter adds a line. Escape stops a running turn.
 */
export function Composer(props: {
  controls: ControlSet;
  /** Drafts are saved under this key; omit to keep the draft in memory only. */
  draftKey?: string;
  storage?: KeyValueStore;
  onSend(text: string, context: ContextRef[]): unknown;
  onStop(): void;
  search?: FileSearch;
  /** Enter sends (desktop). */
  enterSends?: boolean;
  /** Why sending is unavailable, shown in the toolbar (e.g. offline, ended). */
  unavailable?: string | undefined;
  /** Replace the draft (e.g. a failed prompt moved back for editing); a new object each time. */
  restore?: Draft | undefined;
  /** Focus the input whenever this changes (keyboard shortcut). */
  focusTick?: number;
}) {
  const { controls, storage, draftKey, restore, focusTick } = props;
  const [draft, setDraft] = useState(() =>
    storage && draftKey ? loadDraft(storage, draftKey) : { text: '', context: [] },
  );
  const [picking, setPicking] = useState(false);
  const [recent, setRecent] = useState(() => (storage ? loadRecentFiles(storage) : []));
  const input = useRef<HTMLTextAreaElement>(null);
  const canSend = controls.send && draft.text.trim().length > 0;

  useEffect(() => {
    if (storage && draftKey) saveDraft(storage, draftKey, draft);
  }, [storage, draftKey, draft]);

  useEffect(() => {
    if (focusTick) input.current?.focus();
  }, [focusTick]);

  useEffect(() => {
    if (!restore) return;
    setDraft(restore);
    input.current?.focus();
  }, [restore]);

  // Grow with the content up to a cap, then scroll inside the textarea.
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = 'auto';
    if (el.scrollHeight > 0) el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT_PX)}px`;
  }, [draft.text]);

  const submit = (e?: Event) => {
    e?.preventDefault();
    if (!canSend) return;
    const { text, context } = draft;
    if (storage && context.length > 0) {
      setRecent(
        rememberFiles(
          storage,
          context.map((c) => c.path),
        ),
      );
    }
    setDraft({ text: '', context: [] });
    props.onSend(text, context);
    input.current?.focus();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && controls.stop) {
      e.preventDefault();
      props.onStop();
      return;
    }
    if (e.key !== 'Enter' || e.isComposing) return;
    if (e.ctrlKey || e.metaKey || (props.enterSends && !e.shiftKey && !e.altKey)) {
      e.preventDefault();
      submit(e);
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

  const hint = props.unavailable
    ? props.unavailable
    : controls.stop
      ? props.enterSends
        ? 'Esc to stop'
        : ''
      : props.enterSends
        ? '⏎ send · ⇧⏎ new line'
        : '';

  return (
    <>
      <form class="composer" onSubmit={submit} aria-label="Message composer">
        <div class="composer-box">
          {draft.context.length > 0 && (
            <ul class="chips" aria-label="Attached context">
              {draft.context.map((ref) => (
                <li key={refLabel(ref)} class="chip">
                  <Icon name="file" size={12} />
                  <span class="chip-label" title={refLabel(ref)}>
                    {refLabel(ref)}
                  </span>
                  <button
                    type="button"
                    class="chip-remove"
                    aria-label={`Remove ${refLabel(ref)}`}
                    onClick={() => toggle(ref)}
                  >
                    <Icon name="close" size={12} />
                  </button>
                </li>
              ))}
            </ul>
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
            enterkeyhint={props.enterSends ? 'send' : 'enter'}
            onInput={(e) => {
              const text = e.currentTarget.value;
              setDraft((d) => ({ ...d, text }));
            }}
            onKeyDown={onKeyDown}
          />
          <div class="composer-bar">
            {props.search && (
              <button
                type="button"
                class="btn btn-ghost btn-icon"
                aria-label="Add context"
                title="Add context"
                aria-haspopup="dialog"
                disabled={!controls.context}
                onClick={() => setPicking(true)}
              >
                <Icon name="plus" />
              </button>
            )}
            <span class="composer-hint">{hint}</span>
            {controls.stop ? (
              <button
                key="stop"
                type="button"
                class="btn btn-stop btn-small"
                onClick={() => props.onStop()}
              >
                <Icon name="stop" size={12} />
                Stop
              </button>
            ) : (
              <button
                key="send"
                type="submit"
                class="btn btn-primary btn-small btn-send"
                disabled={!canSend}
              >
                <Icon name="send" size={12} />
                Send
              </button>
            )}
          </div>
        </div>
      </form>
      {props.search && (
        <ContextPicker
          open={picking}
          onClose={() => {
            setPicking(false);
            if (props.enterSends) input.current?.focus();
          }}
          search={props.search}
          recent={recent}
          selected={draft.context}
          onToggle={toggle}
        />
      )}
    </>
  );
}
