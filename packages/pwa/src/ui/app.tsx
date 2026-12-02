import type { CommandResult } from '@agent-bridge/protocol';
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import type { Client } from '../client.js';
import { type KeyValueStore, loadTheme, saveTheme, type Theme } from '../state/persist.js';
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
import type { ConnectionState } from '../transport/transport.js';
import { announcement } from './announce.js';
import { Composer } from './composer.js';
import { controlsFor } from './controls.js';
import { Timeline } from './registry.js';
import { useAutoScroll } from './scroll.js';
import { Sheet } from './sheet.js';
import { useStoreState } from './use-store.js';

type AgentInfo = CommandResult<'agents.list'>['agents'][number];

/** Browser services the UI needs beyond the client; injected so components stay testable. */
export interface UiServices {
  storage: KeyValueStore;
  copy(text: string): Promise<void>;
  applyTheme(theme: Theme): void;
}

const CONNECTION_LABEL: Record<ConnectionState['phase'], string> = {
  connecting: 'Connecting…',
  open: 'Connected',
  waiting: 'Reconnecting…',
  failed: 'Disconnected',
  stopped: 'Offline',
};

/** The connected app: header, drawer, and the agent list or the active session. Pairing is in `Root`. */
export function App(props: { store: Store; client: Client; services: UiServices }) {
  const { store, client, services } = props;
  const state = useStoreState(store);
  const session = activeSession(state);
  const [drawer, setDrawer] = useState(false);
  const [theme, setTheme] = useState(() => loadTheme(services.storage));

  useEffect(() => {
    services.applyTheme(theme);
    saveTheme(services.storage, theme);
  }, [services, theme]);

  return (
    <div class="app">
      <Header
        state={state}
        session={session}
        onMenu={() => setDrawer(true)}
        onRetry={() => client.wake()}
      />
      {state.notice && (
        <div class="notice" role="alert">
          <span>{state.notice}</span>
          <button type="button" class="btn btn-ghost" onClick={() => client.dismissNotice()}>
            Dismiss
          </button>
        </div>
      )}
      {session ? (
        <SessionScreen
          key={session.id}
          state={state}
          session={session}
          client={client}
          services={services}
        />
      ) : (
        <Home state={state} client={client} />
      )}
      <Sheet open={drawer} onClose={() => setDrawer(false)} label="Chats" variant="side">
        <Drawer
          state={state}
          client={client}
          theme={theme}
          onTheme={setTheme}
          onDone={() => setDrawer(false)}
        />
      </Sheet>
    </div>
  );
}

function Header(props: {
  state: AppState;
  session: SessionView | undefined;
  onMenu(): void;
  onRetry(): void;
}) {
  const { phase } = props.state.connection;
  const { session } = props;
  return (
    <header class="header">
      <button
        type="button"
        class="btn btn-icon btn-ghost"
        aria-label="Chats"
        aria-haspopup="dialog"
        onClick={props.onMenu}
      >
        <span aria-hidden="true">☰</span>
      </button>
      <div class="header-text">
        <h1 class="header-title">{session ? sessionTitle(session) : 'Agent Bridge'}</h1>
        {session && <p class="header-sub">{sessionSubtitle(session)}</p>}
      </div>
      <output class={`conn conn-${phase}`}>{CONNECTION_LABEL[phase]}</output>
      {(phase === 'waiting' || phase === 'failed') && (
        <button type="button" class="btn btn-ghost" onClick={props.onRetry}>
          Retry
        </button>
      )}
    </header>
  );
}

function Home({ state, client }: { state: AppState; client: Client }) {
  return (
    <main class="home">
      <h2>New chat</h2>
      {state.agents === undefined ? (
        <p class="card-hint">Waiting for your computer…</p>
      ) : state.agents.length === 0 ? (
        <p class="card-hint">No agents are available on your computer.</p>
      ) : (
        <ul class="list">
          {state.agents.map((a) => (
            <AgentRow
              key={a.id}
              agent={a}
              disabled={state.connection.phase !== 'open'}
              onStart={(model) => void client.createSession(a.id, model)}
            />
          ))}
        </ul>
      )}
      {state.order.length > 0 && (
        <>
          <h2>Recent</h2>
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
        class="btn btn-row"
        disabled={props.disabled}
        onClick={() => props.onStart(model || undefined)}
      >
        {agent.displayName}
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

function statusOf(s: SessionView): string {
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
              <span class="session-sub">
                {sessionSubtitle(s)}
                {status && <span class={`badge badge-${status.replace(' ', '-')}`}>{status}</span>}
              </span>
            </button>
            {props.onRename && (
              <button
                type="button"
                class="btn btn-ghost btn-small"
                aria-label={`Rename ${sessionTitle(s)}`}
                onClick={() => setEditing(id)}
              >
                Rename
              </button>
            )}
            {props.onForget && (
              <button
                type="button"
                class="btn btn-ghost btn-small"
                aria-label={`Remove ${sessionTitle(s)} from this device`}
                onClick={() => props.onForget?.(id)}
              >
                Remove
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
  onTheme(theme: Theme): void;
  onDone(): void;
}) {
  const { state, client, onDone } = props;
  return (
    <nav class="drawer" aria-label="Chats">
      <div class="sheet-head">
        <h2>Chats</h2>
        <button type="button" class="btn btn-ghost" onClick={onDone}>
          Close
        </button>
      </div>
      <button
        type="button"
        class="btn btn-primary btn-row"
        onClick={() => {
          client.select(undefined);
          onDone();
        }}
      >
        New chat
      </button>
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
      <fieldset class="themes">
        <legend>Theme</legend>
        {THEMES.map((t) => (
          <label key={t.id} class="theme-option">
            <input
              type="radio"
              name="theme"
              value={t.id}
              checked={props.theme === t.id}
              onChange={() => props.onTheme(t.id)}
            />
            {t.label}
          </label>
        ))}
      </fieldset>
    </nav>
  );
}

function SessionScreen(props: {
  state: AppState;
  session: SessionView;
  client: Client;
  services: UiServices;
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
  const search = useCallback(
    (query: string, limit: number) => client.searchFiles(query, limit),
    [client],
  );
  const working = session.status.state !== 'idle' && !session.ended && !session.lost;

  return (
    <>
      <main class="session" ref={scroller}>
        {session.missed > 0 && (
          <p class="card-hint">Some earlier events are no longer available on your computer.</p>
        )}
        {session.items.length === 0 && !session.ended && !session.lost && (
          <p class="empty">Ask anything about your workspace. Tap + to attach files.</p>
        )}
        <Timeline
          items={session.items}
          ctx={{
            capabilities,
            respond: (requestId, optionId) => client.respond(session.id, requestId, optionId),
            copy: services.copy,
          }}
        />
        {working && (
          <p class={`status status-${session.status.state}`}>
            <span class="status-dot" aria-hidden="true" />
            {session.status.detail ?? session.status.state}
          </p>
        )}
        {(session.ended || session.lost) && (
          <p class="card-hint ended">
            Session ended{session.ended?.error ? `: ${session.ended.error}` : ''}
            {session.lost ? ' (no longer on your computer)' : ''}
          </p>
        )}
      </main>
      {!stuck && (
        <button type="button" class="btn jump" onClick={jump}>
          Jump to latest
        </button>
      )}
      <p class="sr-only" aria-live="polite">
        {announcement(session)}
      </p>
      <Composer
        controls={controls}
        draftKey={session.id}
        storage={services.storage}
        onSend={(text, context) => client.sendPrompt(session.id, text, context)}
        onStop={() => void client.interrupt(session.id)}
        search={search}
      />
    </>
  );
}
