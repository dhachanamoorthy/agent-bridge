import { ContextRef } from '@agent-bridge/protocol';
import type { AppState } from './reducer.js';

/** The subset of `Storage` we use; injected so tests (and private mode) can substitute it. */
export type KeyValueStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export interface Credentials {
  deviceId: string;
  token: string;
}

export interface SavedSessions {
  /** Newest first. */
  sessions: { id: string; agentId: string; title?: string }[];
  active?: string;
}

const CREDENTIALS = 'agent-bridge.device';
const SESSIONS = 'agent-bridge.sessions';
const THEME = 'agent-bridge.theme';
const RECENT = 'agent-bridge.recent-files';
const DRAFT = 'agent-bridge.draft.';
const MAX_RECENT = 20;
const MAX_TITLE = 120;

/** Storage can throw (private mode, quota, blocked site data): every access degrades to "nothing saved". */
function read(storage: KeyValueStore, key: string): unknown {
  try {
    const text = storage.getItem(key);
    return text === null ? undefined : JSON.parse(text);
  } catch {
    return undefined;
  }
}

function write(storage: KeyValueStore, key: string, value: unknown): void {
  try {
    if (value === undefined) storage.removeItem(key);
    else storage.setItem(key, JSON.stringify(value));
  } catch {
    // Not persisted; the app still works for this page load.
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

export function loadCredentials(storage: KeyValueStore): Credentials | undefined {
  const v = read(storage, CREDENTIALS);
  return isRecord(v) && isId(v.deviceId) && isId(v.token)
    ? { deviceId: v.deviceId, token: v.token }
    : undefined;
}

export function saveCredentials(storage: KeyValueStore, c: Credentials | undefined): void {
  write(storage, CREDENTIALS, c);
}

export function loadSessions(storage: KeyValueStore): SavedSessions {
  const v = read(storage, SESSIONS);
  if (!isRecord(v) || !Array.isArray(v.sessions)) return { sessions: [] };
  const sessions = v.sessions.flatMap((s: unknown) => {
    if (!isRecord(s) || !isId(s.id) || !isId(s.agentId)) return [];
    const entry: SavedSessions['sessions'][number] = { id: s.id, agentId: s.agentId };
    if (isId(s.title)) entry.title = s.title.slice(0, MAX_TITLE);
    return [entry];
  });
  const saved: SavedSessions = { sessions };
  if (isId(v.active) && sessions.some((s) => s.id === v.active)) saved.active = v.active;
  return saved;
}

/** Session ids only: history is rebuilt from the server with `sync`, never stored on the phone. */
export function saveSessions(storage: KeyValueStore, state: AppState): void {
  const saved: SavedSessions = {
    sessions: state.order.flatMap((id) => {
      const s = state.sessions[id];
      if (!s || s.lost) return [];
      return [
        s.title === undefined
          ? { id, agentId: s.agentId }
          : { id, agentId: s.agentId, title: s.title },
      ];
    }),
  };
  if (state.activeSessionId !== undefined) saved.active = state.activeSessionId;
  write(storage, SESSIONS, saved);
}

export type Theme = 'system' | 'light' | 'dark';

export function loadTheme(storage: KeyValueStore): Theme {
  const v = read(storage, THEME);
  return v === 'light' || v === 'dark' ? v : 'system';
}

export function saveTheme(storage: KeyValueStore, theme: Theme): void {
  write(storage, THEME, theme === 'system' ? undefined : theme);
}

/** Workspace-relative paths the user picked recently (paths only, never contents). Newest first. */
export function loadRecentFiles(storage: KeyValueStore): string[] {
  const v = read(storage, RECENT);
  return Array.isArray(v) ? v.filter(isId).slice(0, MAX_RECENT) : [];
}

export function rememberFiles(storage: KeyValueStore, paths: string[]): string[] {
  const next = [...new Set([...paths, ...loadRecentFiles(storage)])].slice(0, MAX_RECENT);
  write(storage, RECENT, next);
  return next;
}

/** An unsent prompt: the user's own text plus context references (paths only). */
export interface Draft {
  text: string;
  context: ContextRef[];
}

export function loadDraft(storage: KeyValueStore, sessionId: string): Draft {
  const v = read(storage, DRAFT + sessionId);
  if (!isRecord(v)) return { text: '', context: [] };
  const context = Array.isArray(v.context)
    ? v.context.flatMap((c: unknown) => {
        const parsed = ContextRef.safeParse(c);
        return parsed.success ? [parsed.data] : [];
      })
    : [];
  return { text: typeof v.text === 'string' ? v.text : '', context };
}

export function saveDraft(storage: KeyValueStore, sessionId: string, draft: Draft): void {
  const empty = draft.text.length === 0 && draft.context.length === 0;
  write(storage, DRAFT + sessionId, empty ? undefined : draft);
}
