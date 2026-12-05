import { useEffect, useRef } from 'preact/hooks';

export type ShortcutAction = 'chats' | 'newChat' | 'settings' | 'focusComposer';

/** What the shortcuts list in Settings shows. `Mod` is ⌘ on Apple platforms, else Ctrl. */
export const SHORTCUTS: { keys: string; label: string }[] = [
  { keys: 'Mod K', label: 'Switch chat' },
  { keys: 'Alt N', label: 'New chat' },
  { keys: '/', label: 'Focus the message box' },
  { keys: 'Enter', label: 'Send (Shift+Enter for a new line)' },
  { keys: 'Esc', label: 'Stop the agent / close a sheet' },
  { keys: 'Mod ,', label: 'Settings' },
];

type KeyLike = Pick<
  KeyboardEvent,
  'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'
> & {
  target: EventTarget | null;
};

function typing(target: EventTarget | null): boolean {
  if (typeof target !== 'object' || target === null || !('tagName' in target)) return false;
  const el = target as HTMLElement;
  return (
    el.tagName === 'INPUT' ||
    el.tagName === 'TEXTAREA' ||
    el.tagName === 'SELECT' ||
    el.isContentEditable === true
  );
}

/** The app shortcut a key press means, if any. Pure, so it is easy to test. */
export function shortcutFor(e: KeyLike): ShortcutAction | undefined {
  const mod = e.metaKey || e.ctrlKey;
  if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') return 'chats';
  if (mod && !e.altKey && e.key === ',') return 'settings';
  // Alt+N: `code`, because on a Mac Option+N types a dead key.
  if (e.altKey && !mod && e.code === 'KeyN') return 'newChat';
  if (mod || e.altKey || typing(e.target)) return undefined;
  if (e.key === '/') return 'focusComposer';
  if (e.key === '?') return 'settings';
  return undefined;
}

/** Listen for app shortcuts while `enabled` (fine pointer: a keyboard is likely). */
export function useShortcuts(
  onKeyDown: ((listener: (e: KeyboardEvent) => void) => () => void) | undefined,
  enabled: boolean,
  run: (action: ShortcutAction) => void,
): void {
  const handler = useRef(run);
  handler.current = run;
  useEffect(() => {
    if (!onKeyDown || !enabled) return;
    return onKeyDown((e) => {
      const action = shortcutFor(e);
      if (!action) return;
      e.preventDefault();
      handler.current(action);
    });
  }, [onKeyDown, enabled]);
}
