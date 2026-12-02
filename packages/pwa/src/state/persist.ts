import type { AppState } from './reducer.js';

/** The subset of `Storage` we use; injected so tests (and private mode) can substitute it. */
export type KeyValueStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export interface Credentials {
  deviceId: string;
  token: string;
}

export interface SavedSessions {
  /** Newest first. */
  sessions: { id: string; agentId: string }[];
  active?: string;
}

const CREDENTIALS = 'agent-bridge.device';
const SESSIONS = 'agent-bridge.sessions';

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
  const sessions = v.sessions.flatMap((s: unknown) =>
    isRecord(s) && isId(s.id) && isId(s.agentId) ? [{ id: s.id, agentId: s.agentId }] : [],
  );
  const saved: SavedSessions = { sessions };
  if (isId(v.active) && sessions.some((s) => s.id === v.active)) saved.active = v.active;
  return saved;
}

/** Session ids only: history is rebuilt from the server with `sync`, never stored on the phone. */
export function saveSessions(storage: KeyValueStore, state: AppState): void {
  const saved: SavedSessions = {
    sessions: state.order.flatMap((id) => {
      const s = state.sessions[id];
      return s && !s.lost ? [{ id, agentId: s.agentId }] : [];
    }),
  };
  if (state.activeSessionId !== undefined) saved.active = state.activeSessionId;
  write(storage, SESSIONS, saved);
}
