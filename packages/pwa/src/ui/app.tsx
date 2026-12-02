import type { Client } from '../client.js';
import {
  type AppState,
  activeSession,
  capabilitiesOf,
  isBusy,
  type SessionView,
} from '../state/reducer.js';
import type { Store } from '../state/store.js';
import type { ConnectionState } from '../transport/transport.js';
import { Composer, controlsFor } from './controls.js';
import { Timeline } from './registry.js';
import { useStoreState } from './use-store.js';

const CONNECTION_LABEL: Record<ConnectionState['phase'], string> = {
  connecting: 'Connecting…',
  open: 'Connected',
  waiting: 'Reconnecting…',
  failed: 'Disconnected',
  stopped: 'Offline',
};

/** The connected app: header, agent list or the active session. Pairing is handled by `Root`. */
export function App({ store, client }: { store: Store; client: Client }) {
  const state = useStoreState(store);
  const session = activeSession(state);
  return (
    <div class="app">
      <header class="header">
        {session ? (
          <button type="button" class="btn btn-ghost" onClick={() => client.select(undefined)}>
            ‹ Chats
          </button>
        ) : (
          <span class="header-title">Agent Bridge</span>
        )}
        <span class="header-title">{session ? sessionTitle(session) : ''}</span>
        <output class={`conn conn-${state.connection.phase}`}>
          {CONNECTION_LABEL[state.connection.phase]}
        </output>
      </header>
      {state.notice && (
        <div class="notice" role="alert">
          <span>{state.notice}</span>
          <button type="button" class="btn btn-ghost" onClick={() => client.dismissNotice()}>
            Dismiss
          </button>
        </div>
      )}
      {session ? (
        <SessionScreen state={state} session={session} client={client} />
      ) : (
        <Home state={state} client={client} />
      )}
    </div>
  );
}

function sessionTitle(s: SessionView): string {
  return s.info ? `${s.info.agent.displayName} · ${s.info.workspace.name}` : s.agentId;
}

function Home({ state, client }: { state: AppState; client: Client }) {
  return (
    <main class="home">
      <h2>New chat</h2>
      {state.agents === undefined ? (
        <p class="card-hint">Waiting for your computer…</p>
      ) : (
        <ul class="list">
          {state.agents.map((a) => (
            <li key={a.id}>
              <button
                type="button"
                class="btn btn-row"
                disabled={state.connection.phase !== 'open'}
                onClick={() => void client.createSession(a.id)}
              >
                {a.displayName}
              </button>
            </li>
          ))}
        </ul>
      )}
      {state.order.length > 0 && (
        <>
          <h2>Recent</h2>
          <ul class="list">
            {state.order.map((id) => {
              const s = state.sessions[id];
              return s ? (
                <li key={id}>
                  <button type="button" class="btn btn-row" onClick={() => client.select(id)}>
                    {sessionTitle(s)}
                    {s.ended || s.lost ? ' (ended)' : ''}
                  </button>
                </li>
              ) : null;
            })}
          </ul>
        </>
      )}
    </main>
  );
}

function SessionScreen(props: { state: AppState; session: SessionView; client: Client }) {
  const { state, session, client } = props;
  const capabilities = capabilitiesOf(state, session);
  const controls = controlsFor({
    connection: state.connection,
    capabilities,
    busy: isBusy(session),
    closed: session.ended !== undefined || session.lost !== undefined,
  });
  return (
    <>
      <main class="session">
        {session.missed > 0 && (
          <p class="card-hint">Some earlier events are no longer available on your computer.</p>
        )}
        <Timeline
          items={session.items}
          ctx={{
            capabilities,
            respond: (requestId, optionId) => void client.respond(session.id, requestId, optionId),
          }}
        />
        {session.status.state !== 'idle' && !session.ended && (
          <p class="status" aria-live="polite">
            {session.status.detail ?? session.status.state}
          </p>
        )}
        {(session.ended || session.lost) && (
          <p class="card-hint">
            Session ended{session.ended?.error ? `: ${session.ended.error}` : ''}
            {session.lost ? ' (no longer on your computer)' : ''}
          </p>
        )}
      </main>
      <Composer
        controls={controls}
        onSend={(text) => client.sendPrompt(session.id, text)}
        onStop={() => void client.interrupt(session.id)}
      />
    </>
  );
}
