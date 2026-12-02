import { useEffect, useMemo, useState } from 'preact/hooks';
import { Client } from '../client.js';
import { guessDeviceName, pairDevice, pairingCodeFromHash } from '../pairing/api.js';
import { PairingScreen } from '../pairing/screen.js';
import {
  type Credentials,
  type KeyValueStore,
  loadTheme,
  saveCredentials,
  type Theme,
} from '../state/persist.js';
import { createStore } from '../state/store.js';
import type { SocketFactory } from '../transport/transport.js';
import { App } from './app.js';
import { useStoreState } from './use-store.js';

export interface Environment {
  storage: KeyValueStore;
  connect: SocketFactory;
  fetch: typeof fetch;
  wsUrl: string;
  hash: string;
  userAgent: string;
  clearHash(): void;
  /** Register page-visibility / network listeners; returns a cleanup function. */
  onWake(listener: () => void): () => void;
  copy(text: string): Promise<void>;
  /** Apply a colour theme to the document (`system` follows the OS). */
  applyTheme(theme: Theme): void;
}

/** Pairing gate: without credentials (or after they are revoked) show pairing, else the app. */
export function Root({ env, initial }: { env: Environment; initial: Credentials | undefined }) {
  const [credentials, setCredentials] = useState(initial);
  const [reason, setReason] = useState<string | undefined>();
  const code = useMemo(() => pairingCodeFromHash(env.hash), [env.hash]);

  useEffect(() => {
    if (code) env.clearHash();
  }, [code, env]);

  useEffect(() => {
    env.applyTheme(loadTheme(env.storage));
  }, [env]);

  if (!credentials) {
    return (
      <PairingScreen
        {...(code ? { initialCode: code } : {})}
        {...(reason ? { reason } : {})}
        initialName={guessDeviceName(env.userAgent)}
        pair={(c, name) => pairDevice(env.fetch, c, name)}
        onPaired={(c) => {
          saveCredentials(env.storage, c);
          setReason(undefined);
          setCredentials(c);
        }}
      />
    );
  }
  return (
    <Connected
      key={credentials.token}
      env={env}
      credentials={credentials}
      onUnauthorized={(message) => {
        saveCredentials(env.storage, undefined);
        setReason(`This device needs to be paired again (${message}).`);
        setCredentials(undefined);
      }}
    />
  );
}

function Connected(props: {
  env: Environment;
  credentials: Credentials;
  onUnauthorized(message: string): void;
}) {
  const { env, credentials, onUnauthorized } = props;
  const [{ store, client }] = useState(() => {
    const store = createStore();
    const client = new Client({
      store,
      storage: env.storage,
      url: env.wsUrl,
      token: credentials.token,
      connect: env.connect,
    });
    return { store, client };
  });
  const state = useStoreState(store);

  useEffect(() => {
    client.start();
    const off = env.onWake(() => client.wake());
    return () => {
      off();
      client.stop();
    };
  }, [client, env]);

  const conn = state.connection;
  useEffect(() => {
    if (conn.phase === 'failed' && conn.reason === 'unauthorized') onUnauthorized(conn.message);
  }, [conn, onUnauthorized]);

  if (conn.phase === 'failed' && conn.reason === 'incompatible') {
    return (
      <main class="pairing">
        <h1>Update needed</h1>
        <p>This app and the Agent Bridge extension speak different protocol versions.</p>
        <p class="card-hint">{conn.message}</p>
      </main>
    );
  }
  return <App store={store} client={client} services={env} />;
}
