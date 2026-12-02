import type {
  Capabilities,
  CommandResult,
  EventData,
  LooseEnvelope,
  ProtocolEvent,
} from '@agent-bridge/protocol';
import type { ConnectionState } from '../transport/transport.js';

type AgentInfo = CommandResult<'agents.list'>['agents'][number];
type PermissionOption = EventData<'permission.request'>['options'][number];

export type TimelineItem =
  | {
      kind: 'message';
      id: string;
      role: 'user' | 'assistant';
      text: string;
      done: boolean;
      usage?: EventData<'message.done'>['usage'];
    }
  | {
      kind: 'tool';
      id: string;
      name: string;
      summary: string;
      input?: unknown;
      result?: EventData<'tool.result'>;
    }
  | {
      kind: 'permission';
      id: string;
      action: string;
      detail: string;
      options: PermissionOption[];
      /**
       * `answered`: this device chose `answer`. `closed`: the turn moved on without us (another device
       * answered, or the turn ended/was interrupted).
       */
      state: 'pending' | 'answered' | 'closed';
      answer?: string;
    }
  /** Any other event (reserved `diff`, or a type this client does not know): rendered by type or fallback. */
  | { kind: 'event'; id: string; type: string; data: unknown };

interface SessionInfo {
  agent: { id: string; displayName: string };
  model?: string;
  capabilities: Capabilities;
  workspace: { name: string };
}

export interface SessionView {
  id: string;
  agentId: string;
  /** Set by the user (rename); kept on this device only. */
  title?: string;
  /** From `session.started`; absent until it is replayed. */
  info?: SessionInfo;
  /** Highest seq applied. Events with seq <= lastSeq are duplicates and are ignored. */
  lastSeq: number;
  /** A gap was seen live; the client must `sync(afterSeq: lastSeq)`. Events past it are not applied. */
  needsSync: boolean;
  /**
   * A `sync` is in flight. Its replay may legitimately skip events the server no longer holds, so
   * forward gaps are accepted (and counted in `missed`) until the response arrives.
   */
  syncing: boolean;
  /** Events the server could not replay. */
  missed: number;
  status: EventData<'status'>;
  ended?: EventData<'session.ended'>;
  /** The server no longer knows the session (e.g. it restarted). */
  lost?: string;
  items: TimelineItem[];
  /** `kind:id` -> index in `items`. */
  index: Record<string, number>;
}

export interface AppState {
  connection: ConnectionState;
  agents?: AgentInfo[];
  sessions: Record<string, SessionView>;
  /** Session ids, newest first. */
  order: string[];
  activeSessionId?: string;
  /** Last user-facing problem (failed command etc.), shown until dismissed. */
  notice?: string;
}

export type Action =
  | { type: 'connection'; state: ConnectionState }
  | { type: 'agents'; agents: AgentInfo[] }
  | { type: 'session.add'; sessionId: string; agentId: string; select?: boolean; title?: string }
  | { type: 'session.select'; sessionId: string | undefined }
  | { type: 'session.rename'; sessionId: string; title: string }
  | { type: 'session.remove'; sessionId: string }
  | { type: 'session.lost'; sessionId: string; message: string }
  | { type: 'sync.started'; sessionId: string }
  | { type: 'sync.done'; sessionId: string }
  | { type: 'event'; event: ProtocolEvent }
  | { type: 'foreign'; envelope: LooseEnvelope; render: boolean }
  | { type: 'permission.answered'; sessionId: string; requestId: string; optionId: string }
  | { type: 'permission.closed'; sessionId: string; requestId: string }
  | { type: 'notice'; text: string | undefined };

export const initialState: AppState = {
  connection: { phase: 'stopped' },
  sessions: {},
  order: [],
};

export function emptySession(id: string, agentId: string): SessionView {
  return {
    id,
    agentId,
    lastSeq: 0,
    needsSync: false,
    syncing: false,
    missed: 0,
    status: { state: 'idle' },
    items: [],
    index: {},
  };
}

/** Pure: same actions in, same state out. Never mutates its inputs. */
export function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case 'connection':
      return { ...state, connection: action.state };
    case 'agents':
      return { ...state, agents: action.agents };
    case 'notice': {
      if (action.text !== undefined) return { ...state, notice: action.text };
      const { notice: _, ...rest } = state;
      return rest;
    }
    case 'session.add': {
      const exists = state.sessions[action.sessionId];
      const fresh = emptySession(action.sessionId, action.agentId);
      if (action.title) fresh.title = action.title;
      const next = exists
        ? state
        : {
            ...state,
            sessions: { ...state.sessions, [action.sessionId]: fresh },
            order: [action.sessionId, ...state.order],
          };
      return action.select ? { ...next, activeSessionId: action.sessionId } : next;
    }
    case 'session.select': {
      if (action.sessionId === undefined) {
        const { activeSessionId: _, ...rest } = state;
        return rest;
      }
      return state.sessions[action.sessionId]
        ? { ...state, activeSessionId: action.sessionId }
        : state;
    }
    case 'session.rename': {
      const title = action.title.trim();
      return updateSession(state, action.sessionId, (s) => {
        if ((s.title ?? '') === title) return s;
        if (title) return { ...s, title };
        const { title: _, ...rest } = s;
        return rest;
      });
    }
    case 'session.remove': {
      if (!state.sessions[action.sessionId]) return state;
      const { [action.sessionId]: _, ...sessions } = state.sessions;
      const next: AppState = {
        ...state,
        sessions,
        order: state.order.filter((id) => id !== action.sessionId),
      };
      if (state.activeSessionId === action.sessionId) delete next.activeSessionId;
      return next;
    }
    case 'session.lost':
      return updateSession(state, action.sessionId, (s) => ({
        ...closePermissions(s),
        lost: action.message,
      }));
    case 'sync.started':
      return updateSession(state, action.sessionId, (s) => ({
        ...s,
        syncing: true,
        needsSync: false,
      }));
    case 'sync.done':
      return updateSession(state, action.sessionId, (s) =>
        s.syncing ? { ...s, syncing: false } : s,
      );
    case 'event':
      return applyEnvelope(state, action.event, (s) => applyEvent(s, action.event));
    case 'foreign': {
      const { envelope } = action;
      return applyEnvelope(state, envelope, (s) =>
        action.render
          ? append(s, `e:${envelope.seq}`, {
              kind: 'event',
              id: String(envelope.seq),
              type: envelope.type,
              data: envelope.data,
            })
          : s,
      );
    }
    case 'permission.answered':
      return updateSession(state, action.sessionId, (s) =>
        updateItem(s, `p:${action.requestId}`, (item) =>
          item.kind === 'permission' && item.state === 'pending'
            ? { ...item, state: 'answered', answer: action.optionId }
            : item,
        ),
      );
    case 'permission.closed':
      return updateSession(state, action.sessionId, (s) =>
        updateItem(s, `p:${action.requestId}`, (item) =>
          item.kind === 'permission' && item.state === 'pending'
            ? { ...item, state: 'closed' }
            : item,
        ),
      );
  }
}

/** Seq bookkeeping shared by known and foreign events: dedupe, gap detection, lazy session creation. */
function applyEnvelope(
  state: AppState,
  envelope: { seq: number; sessionId: string; agentId: string },
  apply: (s: SessionView) => SessionView,
): AppState {
  const existing = state.sessions[envelope.sessionId];
  const session = existing ?? emptySession(envelope.sessionId, envelope.agentId);
  if (envelope.seq <= session.lastSeq) return state;
  const gap = envelope.seq - session.lastSeq - 1;
  if (gap > 0 && !session.syncing) {
    if (session.needsSync && existing) return state;
    return putSession(state, { ...session, needsSync: true }, !existing);
  }
  const next = { ...apply(session), lastSeq: envelope.seq, missed: session.missed + gap };
  return putSession(state, next, !existing);
}

function applyEvent(s: SessionView, event: ProtocolEvent): SessionView {
  switch (event.type) {
    case 'session.started': {
      const { agent, capabilities, workspace, model } = event.data;
      const info: SessionInfo = { agent, capabilities, workspace };
      if (model !== undefined) info.model = model;
      return { ...s, agentId: event.agentId, info };
    }
    case 'session.ended':
      return { ...closePermissions(s), ended: event.data, status: { state: 'idle' } };
    case 'status': {
      const next = { ...s, status: event.data };
      // A turn that ended can no longer be waiting on a permission answer.
      return event.data.state === 'idle' || event.data.state === 'error'
        ? closePermissions(next)
        : next;
    }
    case 'message.delta': {
      const { messageId, role, text } = event.data;
      const key = `m:${messageId}`;
      if (key in s.index) {
        return updateItem(s, key, (item) =>
          item.kind === 'message' ? { ...item, text: item.text + text } : item,
        );
      }
      return append(s, key, { kind: 'message', id: messageId, role, text, done: false });
    }
    case 'message.done': {
      const { usage } = event.data;
      return updateItem(s, `m:${event.data.messageId}`, (item) => {
        if (item.kind !== 'message') return item;
        const done = { ...item, done: true };
        if (usage) done.usage = usage;
        return done;
      });
    }
    case 'tool.call': {
      const { callId, name, summary, input } = event.data;
      const key = `t:${callId}`;
      if (key in s.index) return s;
      const item: TimelineItem = { kind: 'tool', id: callId, name, summary };
      if (input !== undefined) item.input = input;
      return append(s, key, item);
    }
    case 'tool.result': {
      const key = `t:${event.data.callId}`;
      if (!(key in s.index)) {
        // Result without a call (e.g. the call fell out of the server's ring buffer): still show it.
        return append(s, key, {
          kind: 'tool',
          id: event.data.callId,
          name: 'tool',
          summary: event.data.summary ?? '',
          result: event.data,
        });
      }
      return updateItem(s, key, (item) =>
        item.kind === 'tool' ? { ...item, result: event.data } : item,
      );
    }
    case 'permission.request': {
      const { requestId, action, detail, options } = event.data;
      const key = `p:${requestId}`;
      if (key in s.index) return s;
      return append(s, key, {
        kind: 'permission',
        id: requestId,
        action,
        detail,
        options,
        state: 'pending',
      });
    }
    case 'diff':
      return append(s, `e:${event.seq}`, {
        kind: 'event',
        id: String(event.seq),
        type: event.type,
        data: event.data,
      });
  }
}

function closePermissions(s: SessionView): SessionView {
  if (!s.items.some((i) => i.kind === 'permission' && i.state === 'pending')) return s;
  return {
    ...s,
    items: s.items.map((i) =>
      i.kind === 'permission' && i.state === 'pending' ? { ...i, state: 'closed' } : i,
    ),
  };
}

function append(s: SessionView, key: string, item: TimelineItem): SessionView {
  return { ...s, items: [...s.items, item], index: { ...s.index, [key]: s.items.length } };
}

function updateItem(
  s: SessionView,
  key: string,
  update: (item: TimelineItem) => TimelineItem,
): SessionView {
  const at = s.index[key];
  const item = at === undefined ? undefined : s.items[at];
  if (at === undefined || !item) return s;
  const next = update(item);
  if (next === item) return s;
  const items = s.items.slice();
  items[at] = next;
  return { ...s, items };
}

function updateSession(
  state: AppState,
  id: string,
  update: (s: SessionView) => SessionView,
): AppState {
  const s = state.sessions[id];
  if (!s) return state;
  const next = update(s);
  return next === s ? state : { ...state, sessions: { ...state.sessions, [id]: next } };
}

function putSession(state: AppState, s: SessionView, isNew: boolean): AppState {
  return {
    ...state,
    sessions: { ...state.sessions, [s.id]: s },
    order: isNew ? [s.id, ...state.order] : state.order,
  };
}

// ---- Selectors ----

export function activeSession(state: AppState): SessionView | undefined {
  return state.activeSessionId === undefined ? undefined : state.sessions[state.activeSessionId];
}

/** The agent is working on a turn (interrupt makes sense, a new prompt does not). */
export function isBusy(s: SessionView): boolean {
  return !s.ended && !s.lost && (s.status.state === 'thinking' || s.status.state === 'running');
}

/** Capabilities from `session.started`, else from `agents.list`. */
export function capabilitiesOf(state: AppState, s: SessionView): Capabilities | undefined {
  return s.info?.capabilities ?? state.agents?.find((a) => a.id === s.agentId)?.capabilities;
}

const MAX_DERIVED_TITLE = 60;

/** User title, else the first prompt, else agent · workspace. */
export function sessionTitle(s: SessionView): string {
  if (s.title) return s.title;
  const first = s.items.find((i) => i.kind === 'message' && i.role === 'user');
  const text = first?.kind === 'message' ? first.text.trim().replace(/\s+/g, ' ') : '';
  if (text) return text.length > MAX_DERIVED_TITLE ? `${text.slice(0, MAX_DERIVED_TITLE)}…` : text;
  return s.info ? `${s.info.agent.displayName} · ${s.info.workspace.name}` : s.agentId;
}

/** Short description of where the session runs, e.g. "Mock · demo". */
export function sessionSubtitle(s: SessionView): string {
  const base = s.info ? `${s.info.agent.displayName} · ${s.info.workspace.name}` : s.agentId;
  return s.info?.model ? `${base} · ${s.info.model}` : base;
}
