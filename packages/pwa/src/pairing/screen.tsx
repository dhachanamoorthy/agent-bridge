import { useState } from 'preact/hooks';
import type { Credentials } from '../state/persist.js';
import { Icon } from '../ui/icon.js';
import type { PairResult } from './api.js';

export function PairingScreen(props: {
  initialCode?: string;
  initialName: string;
  /** Shown above the form, e.g. why the previous token stopped working. */
  reason?: string;
  pair(code: string, deviceName: string): Promise<PairResult>;
  onPaired(credentials: Credentials): void;
}) {
  const [code, setCode] = useState(props.initialCode ?? '');
  const [name, setName] = useState(props.initialName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();

  const submit = async (e: Event) => {
    e.preventDefault();
    if (busy || !code.trim()) return;
    setBusy(true);
    setError(undefined);
    const result = await props.pair(code, name);
    setBusy(false);
    if (result.ok) props.onPaired(result.credentials);
    else setError(result.message);
  };

  return (
    <main class="pairing">
      <div class="pairing-card">
        <div class="pairing-logo">
          <Icon name="link" size={22} />
        </div>
        <h1>Pair this device</h1>
        <p class="pairing-lead">
          In VS Code, run <strong>Agent Bridge: Pair Device</strong> and scan the QR code, or type
          the code shown.
        </p>
        {props.reason && <p class="notice notice-warn">{props.reason}</p>}
        <form onSubmit={submit}>
          <label for="pair-code">Pairing code</label>
          <input
            id="pair-code"
            class="input-code"
            value={code}
            autocomplete="one-time-code"
            autocapitalize="characters"
            spellcheck={false}
            required
            onInput={(e) => setCode(e.currentTarget.value)}
          />
          <label for="pair-name">Device name</label>
          <input id="pair-name" value={name} onInput={(e) => setName(e.currentTarget.value)} />
          {error && (
            <p class="error" role="alert">
              {error}
            </p>
          )}
          <button type="submit" class="btn btn-primary" disabled={busy || !code.trim()}>
            {busy ? 'Pairing…' : 'Pair'}
          </button>
        </form>
        <p class="card-hint pairing-foot">
          This device connects straight to your computer. Chat history stays there; only the access
          key, chat names and drafts are kept here.
        </p>
      </div>
    </main>
  );
}
