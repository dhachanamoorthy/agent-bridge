import type { CommandResult } from '@agent-bridge/protocol';
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Client } from '../client.js';
import {
  type Draft,
  type KeyValueStore,
  loadTheme,
  saveTheme,
  type Theme,
} from '../state/persist.js';
import {
  type AppState,
  activeSession,
  capabilitiesOf,
  isBusy,
  type SessionView,
  sessionSubtitle,
  sessionTitle,
} from '../state/reducer.js';
import type { Store } from '../state/store.js';
import { announcement } from './announce.js';
import { Composer } from './composer.js';
import { ConnectionBanner, ConnectionPill } from './connection.js';
import { controlsFor } from './controls.js';
import { relativeTime } from './format.js';
import { FINE_POINTER, type MediaService, useMedia, useNow, WIDE } from './hooks.js';
import { Icon } from './icon.js';
import { PULL_THRESHOLD, usePull } from './pull.js';
import { type RenderContext, Timeline } from './registry.js';
import { useAutoScroll } from './scroll.js';
import { Settings } from './settings.js';
import { Sheet } from './sheet.js';
import { useShortcuts } from './shortcuts.js';
import { Toast } from './toast.js';
import { useStoreState } from './use-store.js';

type AgentInfo = CommandResult<'agents.list'>['agents'][number];

/** Browser services the UI needs beyond the client; injected so components stay testable. */
export interface UiServices {
  storage: KeyValueStore;
  copy(text: string): Promise<void>;
  applyTheme(theme: Theme): void;
  /** CSS media queries (layout, pointer); without it the phone layout is used. */
  media?: MediaService;
  /** Document-level key presses, for shortcuts; returns a cleanup function. */
  onKeyDown?(listener: (e: KeyboardEvent) => void): () => void;
  userAgent?: string;
  /** Forget this device's credentials and return to pairing. */
  unpair?(): void;
  /** Where the computer is reached, shown in Settings. */
  origin?: string;
  deviceId?: string;
}

/** The connected app: header, chats (drawer or sidebar), and the agent list or the active session. */
export function App(props: { store: Store; client: Client; services: UiServices }) {
  const { store, client, services } = props;
  const state = useStoreState(store);
  const session = activeSession(state);
  const wide = useMedia(services.media, WIDE);
  const fine = useMedia(services.media, FINE_POINTER);
  const [drawer, setDrawer] = useState(false);
  const [settings, setSettings] = useState(false);
  const [focusTick, setFocusTick] = useState(0);
  const [theme, setTheme] = useState(() => loadTheme(services.storage));
  const sidebar = useRef<HTMLElement>(null);

  useEffect(() => {
    services.applyTheme(theme);
    saveTheme(services.storage, theme);
  }, [services, theme]);

  useShortcuts(services.onKeyDown, fine, (action) => {
    switch (action) {
      case 'chats':
        if (wide) {
          // First match in priority order (a selector list would return the first in the DOM).
          const target = ['.session-pick[aria-current="page"]', '.session-pick', '.btn-new']
            .map((q) => sidebar.current?.querySelector<HTMLElement>(q))
            .find((e) => e);
          target?.focus();
        } else {
          setDrawer(true);
        }
        return;
      case 'newChat':
        client.select(undefined);
        setDrawer(false);
        return;
      case 'settings':
        setSettings(true);
        return;
      case 'focusComposer':
        setFocusTick((n) => n + 1);
        return;
    }
  });

  const drawerProps = {
    state,
    client,
    theme,
    onTheme: setTheme,
    onSettings: () => {
      setDrawer(false);
      setSettings(true);
    },
  };
  const busy = session !== undefined && isBusy(session);

  return (
    <div class={`app${wide ? ' is-wide' : ''}`}>
      {wide && (
        <aside class="sidebar" ref={sidebar}>
          <Drawer {...drawerProps} docked onDone={() => {}} />
        </aside>
      )}
      <div class="main-col">
        <Header
          state={state}
          session={session}
          busy={busy}
          showMenu={!wide}
          onMenu={() => setDrawer(true)}
          onNewChat={() => client.select(undefined)}
        />
        <ConnectionBanner connection={state.connection} onRetry={() => client.wake()} />
        <Toast notice={state.notice} onDismiss={() => client.dismissNotice()} />
        {session ? (
          <SessionScreen
            key={session.id}
            state={state}
            session={session}
            client={client}
            services={services}
            enterSends={fine}
            focusTick={focusTick}
          />
        ) : (
          <Home state={state} client={client} />
        )}
      </div>
      {!wide && (
        <Sheet open={drawer} onClose={() => setDrawer(false)} label="Chats" variant="side">
          <Drawer {...drawerProps} onDone={() => setDrawer(false)} />
        </Sheet>
      )}
      <Sheet open={settings} onClose={() => setSettings(false)} label="Settings">
        <Settings
          connection={state.connection}
          origin={services.origin}
          deviceId={services.deviceId}
          userAgent={services.userAgent}
          showShortcuts={fine}
          onUnpair={services.unpair}
          onDone={() => setSettings(false)}
        />
      </Sheet>
    </div>
  );
}

function Header(props: {
  state: AppState;
  session: SessionView | undefined;
  busy: boolean;
  showMenu: boolean;
  onMenu(): void;
  onNewChat(): void;
}) {
  const { session } = props;
  return (
    <header class="header">
      {props.showMenu && (
        <button
          type="button"
          class="btn btn-icon btn-ghost"
          aria-label="Chats"
          title="Chats"
          aria-haspopup="dialog"
          onClick={props.onMenu}
        >
          <Icon name="menu" />
        </button>
      )}
      <div class="header-text">
        <h1 class="header-title">{session ? sessionTitle(session) : 'Agent Bridge'}</h1>
        {session && <p class="header-sub">{sessionSubtitle(session)}</p>}
      </div>
      {session && (
        <button
          type="button"
          class="btn btn-icon btn-ghost"
          aria-label="New chat"
          title="New chat"
          onClick={props.onNewChat}
        >
          <Icon name="plus" />
        </button>
      )}
      <ConnectionPill connection={props.state.connection} />
      {props.busy && <div class="progress" aria-hidden="true" />}
    </header>
  );
}

function Skeleton({ rows }: { rows: number }) {
  return (
    <div class="skeleton" aria-hidden="true">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} class="skeleton-row" />
      ))}
    </div>
  );
}

function PullIndicator({ distance }: { distance: number }) {
  if (distance <= 0) return null;
  const ready = distance >= PULL_THRESHOLD;
  return (
    <div class={`pull${ready ? ' is-ready' : ''}`} style={{ height: `${distance}px` }}>
      <Icon name="refresh" size={14} />
      {ready ? 'Release to reconnect' : 'Pull to reconnect'}
    </div>
  );
}

function Home({ state, client }: { state: AppState; client: Client }) {
  const main = useRef<HTMLElement>(null);
  const offline = state.connection.phase !== 'open';
  const pull = usePull(main, offline, () => client.wake());
  return (
    <main class="home" ref={main}>
      <PullIndicator distance={pull} />
      <div class="hero">
        <Icon name="sparkle" size={28} />
        <p class="hero-text">Chat with the coding agents on your computer.</p>
      </div>
      <h2 class="section-title">New chat</h2>
      {state.agents === undefined ? (
        <>
          <p class="card-hint">Waiting for your computer…</p>
          <Skeleton rows={2} />
        </>
      ) : state.agents.length === 0 ? (
        <p class="card-hint empty-inline">
          No agents are available on your computer. Check the Agent Bridge settings in VS Code.
        </p>
      ) : (
        <ul class="list agents">
          {state.agents.map((a) => (
            <AgentRow
              key={a.id}
              agent={a}
              disabled={offline}
              onStart={(model) => void client.createSession(a.id, model)}
            />
          ))}
        </ul>
      )}
      {state.order.length > 0 && (
        <>
          <h2 class="section-title">Recent</h2>
          <SessionList state={state} onSelect={(id) => client.select(id)} />
        </>
      )}
    </main>
  );
}

/** One agent; a model picker appears only when the agent reports `modelSwitch` and lists models. */
function AgentRow(props: { agent: AgentInfo; disabled: boolean; onStart(model?: string): void }) {
  const { agent } = props;
  const [model, setModel] = useState('');
  const models = agent.capabilities.modelSwitch ? (agent.models ?? []) : [];
  return (
    <li class="agent-row">
      <button
        type="button"
        class="btn btn-row agent-pick"
        disabled={props.disabled}
        onClick={() => props.onStart(model || undefined)}
      >
        <Icon name="sparkle" class="agent-icon" />
        <span class="agent-name">{agent.displayName}</span>
        <Icon name="chevron" class="agent-go" />
      </button>
      {models.length > 0 && (
        <select
          class="select"
          aria-label={`Model for ${agent.displayName}`}
          value={model}
          onChange={(e) => setModel(e.currentTarget.value)}
        >
          <option value="">Default model</option>
          {models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.displayName}
            </option>
          ))}
        </select>
      )}
    </li>
  );
}

type SessionStatus = 'gone' | 'ended' | 'needs you' | 'working' | '';
const STATUS_CLASS: Record<Exclude<SessionStatus, ''>, string> = {
  gone: 'badge-gone',
  ended: 'badge-ended',
  'needs you': 'badge-needs-you',
  working: 'badge-working',
};

function statusOf(s: SessionView): SessionStatus {
  if (s.lost) return 'gone';
  if (s.ended) return 'ended';
  if (s.items.some((i) => i.kind === 'permission' && i.state === 'pending')) return 'needs you';
  return isBusy(s) ? 'working' : '';
}

function SessionList(props: {
  state: AppState;
  onSelect(id: string): void;
  onRename?(id: string, title: string): void;
  onForget?(id: string): void;
}) {
  const { state } = props;
  const [editing, setEditing] = useState<string | undefined>();
  const now = useNow(60_000);
  return (
    <ul class="list sessions">
      {state.order.map((id) => {
        const s = state.sessions[id];
        if (!s) return null;
        const status = statusOf(s);
        if (editing === id && props.onRename) {
          const rename = props.onRename;
          return (
            <li key={id}>
              <RenameForm
                initial={sessionTitle(s)}
                onSave={(title) => {
                  rename(id, title);
                  setEditing(undefined);
                }}
                onCancel={() => setEditing(undefined)}
              />
            </li>
          );
        }
        return (
          <li key={id} class="session-row">
            <button
              type="button"
              class="btn btn-row session-pick"
              aria-current={state.activeSessionId === id ? 'page' : undefined}
              onClick={() => props.onSelect(id)}
            >
              <span class="session-title">{sessionTitle(s)}</span>
              {s.updatedAt !== undefined && (
                <span class="session-time">{relativeTime(s.updatedAt, now)}</span>
              )}
              <span class="session-sub">
                {sessionSubtitle(s)}
                {status && <span class={`badge ${STATUS_CLASS[status]}`}>{status}</span>}
              </span>
            </button>
            {props.onRename && (
              <button
                type="button"
                class="btn btn-ghost btn-icon row-action"
                aria-label={`Rename ${sessionTitle(s)}`}
                title="Rename"
                onClick={() => setEditing(id)}
              >
                <Icon name="edit" size={14} />
              </button>
            )}
            {props.onForget && (
              <button
                type="button"
                class="btn btn-ghost btn-icon row-action"
                aria-label={`Remove ${sessionTitle(s)} from this device`}
                title="Remove from this device"
                onClick={() => props.onForget?.(id)}
              >
                <Icon name="trash" size={14} />
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function RenameForm(props: { initial: string; onSave(title: string): void; onCancel(): void }) {
  const [title, setTitle] = useState(props.initial);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    ref.current?.select();
  }, []);
  return (
    <form
      class="rename"
      onSubmit={(e) => {
        e.preventDefault();
        props.onSave(title);
      }}
    >
      <label class="sr-only" for="rename-input">
        Chat name
      </label>
      <input
        id="rename-input"
        ref={ref}
        value={title}
        maxLength={120}
        onInput={(e) => setTitle(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            props.onCancel();
          }
        }}
      />
      <button type="submit" class="btn btn-primary btn-small">
        Save
      </button>
      <button type="button" class="btn btn-ghost btn-small" onClick={props.onCancel}>
        Cancel
      </button>
    </form>
  );
}

const THEMES: { id: Theme; label: string }[] = [
  { id: 'system', label: 'System' },
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
];

function Drawer(props: {
  state: AppState;
  client: Client;
  theme: Theme;
  /** In the wide layout the list is a persistent sidebar: no Close button. */
  docked?: boolean;
  onTheme(theme: Theme): void;
  onSettings(): void;
  onDone(): void;
}) {
  const { state, client, onDone } = props;
  return (
    <nav class="drawer" aria-label="Chats">
      <div class="sheet-head">
        <h2>Chats</h2>
        {!props.docked && (
          <button type="button" class="btn btn-ghost btn-small" onClick={onDone}>
            Close
          </button>
        )}
      </div>
      <button
        type="button"
        class="btn btn-primary btn-row btn-new"
        onClick={() => {
          client.select(undefined);
          onDone();
        }}
      >
        <Icon name="plus" size={14} />
        New chat
      </button>
      <div class="drawer-list">
        {state.order.length === 0 ? (
          <p class="card-hint">No chats on this device yet.</p>
        ) : (
          <SessionList
            state={state}
            onSelect={(id) => {
              client.select(id);
              onDone();
            }}
            onRename={(id, title) => client.rename(id, title)}
            onForget={(id) => client.forget(id)}
          />
        )}
      </div>
      <div class="drawer-foot">
        <fieldset class="themes">
          <legend>Theme</legend>
          <span class="segmented">
            {THEMES.map((t) => (
              <label key={t.id} class="theme-option">
                <input
                  type="radio"
                  name="theme"
                  value={t.id}
                  checked={props.theme === t.id}
                  onChange={() => props.onTheme(t.id)}
                />
                <span>{t.label}</span>
              </label>
            ))}
          </span>
        </fieldset>
        <button type="button" class="btn btn-ghost btn-row" onClick={props.onSettings}>
          <Icon name="settings" size={14} />
          Settings
        </button>
      </div>
    </nav>
  );
}

/** Why the composer cannot send right now, if that is not obvious from the turn itself. */
function unavailable(state: AppState, session: SessionView): string | undefined {
  if (session.lost) return 'This chat is no longer on your computer';
  if (session.ended) return 'Session ended';
  if (state.connection.phase !== 'open') return 'Offline: waiting for your computer';
  return undefined;
}

function SessionScreen(props: {
  state: AppState;
  session: SessionView;
  client: Client;
  services: UiServices;
  enterSends: boolean;
  focusTick: number;
}) {
  const { state, session, client, services } = props;
  const capabilities = capabilitiesOf(state, session);
  const controls = controlsFor({
    connection: state.connection,
    capabilities,
    busy: isBusy(session),
    closed: session.ended !== undefined || session.lost !== undefined,
  });
  const scroller = useRef<HTMLElement>(null);
  const { stuck, jump } = useAutoScroll(scroller, session.items);
  const [restore, setRestore] = useState<Draft | undefined>();
  const offline = state.connection.phase !== 'open';
  const pull = usePull(scroller, offline, () => client.wake());

  // Items that arrived while scrolled away from the bottom get a dot on "Jump to latest".
  const seenCount = useRef(session.items.length);
  if (stuck) seenCount.current = session.items.length;
  const unseen = !stuck && session.items.length > seenCount.current;

  const search = useCallback(
    (query: string, limit: number) => client.searchFiles(query, limit),
    [client],
  );
  const sessionId = session.id;
  const agentName = session.info?.agent.displayName;
  const { copy } = services;
  const ctx = useMemo<RenderContext>(
    () => ({
      capabilities,
      ...(agentName ? { agentName } : {}),
      respond: (requestId, optionId) => client.respond(sessionId, requestId, optionId),
      copy,
      retry: (localId) => void client.retryPrompt(sessionId, localId),
      edit: (localId) => {
        const sent = client.discardPrompt(sessionId, localId);
        if (sent) setRestore({ text: sent.text, context: sent.context });
      },
    }),
    [capabilities, agentName, client, sessionId, copy],
  );

  const working = session.status.state !== 'idle' && !session.ended && !session.lost;
  const closed = session.ended !== undefined || session.lost !== undefined;
  const empty = session.items.length === 0 && !closed;
  const loading =
    empty && (session.syncing || (offline && session.lastSeq === 0 && !!session.info));

  return (
    <>
      <main class="session" ref={scroller}>
        <PullIndicator distance={pull} />
        {session.missed > 0 && (
          <p class="card-hint missed">
            <Icon name="history" size={12} />
            Some earlier events are no longer available on your computer.
          </p>
        )}
        {loading ? (
          <Skeleton rows={3} />
        ) : (
          empty && (
            <div class="empty">
              <Icon name="sparkle" size={24} />
              <p class="empty-title">{agentName ?? 'Agent'}</p>
              <p>
                Ask anything about{' '}
                <span class="mono">{session.info?.workspace.name ?? 'your workspace'}</span>. Use +
                to attach files.
              </p>
            </div>
          )
        )}
        <Timeline items={session.items} ctx={ctx} />
        {working && (
          <p class={`status status-${session.status.state}`}>
            <span class="status-dot" aria-hidden="true" />
            {session.status.detail ?? session.status.state}
          </p>
        )}
        {closed && (
          <p class="card-hint ended">
            Session ended{session.ended?.error ? `: ${session.ended.error}` : ''}
            {session.lost ? ' (no longer on your computer)' : ''}
          </p>
        )}
      </main>
      <div class="dock">
        {!stuck && (
          <button type="button" class="btn jump" onClick={jump}>
            <Icon name="arrow-down" size={14} />
            Jump to latest
            {unseen && <span class="jump-dot" aria-hidden="true" />}
          </button>
        )}
        <p class="sr-only" aria-live="polite">
          {announcement(session)}
        </p>
        <Composer
          controls={controls}
          draftKey={session.id}
          storage={services.storage}
          onSend={(text, context) => void client.sendPrompt(session.id, text, context)}
          onStop={() => void client.interrupt(session.id)}
          search={search}
          enterSends={props.enterSends}
          unavailable={unavailable(state, session)}
          restore={restore}
          focusTick={props.focusTick}
        />
      </div>
    </>
  );
}
