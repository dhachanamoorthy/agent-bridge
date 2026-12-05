import { PROTOCOL_VERSION } from '@agent-bridge/protocol';
import { useState } from 'preact/hooks';
import type { ConnectionState } from '../transport/transport.js';
import { CONNECTION_LABEL } from './connection.js';
import { Icon } from './icon.js';
import { SHORTCUTS } from './shortcuts.js';

const IS_APPLE = /Mac|iPhone|iPad/i;

/** Settings sheet body: connection details, keyboard shortcuts, and unpairing this device. */
export function Settings(props: {
  connection: ConnectionState;
  origin?: string | undefined;
  deviceId?: string | undefined;
  userAgent?: string | undefined;
  showShortcuts: boolean;
  onUnpair?: (() => void) | undefined;
  onDone(): void;
}) {
  const [confirming, setConfirming] = useState(false);
  const mod = IS_APPLE.test(props.userAgent ?? '') ? '⌘' : 'Ctrl';
  return (
    <div class="settings">
      <div class="sheet-head">
        <h2>Settings</h2>
        <button type="button" class="btn btn-primary btn-small" onClick={props.onDone}>
          Done
        </button>
      </div>

      <section class="settings-group" aria-labelledby="settings-connection">
        <h3 id="settings-connection" class="section-title">
          Connection
        </h3>
        <dl class="kv">
          <div>
            <dt>Status</dt>
            <dd>{CONNECTION_LABEL[props.connection.phase]}</dd>
          </div>
          {props.origin && (
            <div>
              <dt>Computer</dt>
              <dd class="mono">{props.origin}</dd>
            </div>
          )}
          {props.deviceId && (
            <div>
              <dt>This device</dt>
              <dd class="mono">{props.deviceId}</dd>
            </div>
          )}
          <div>
            <dt>Protocol</dt>
            <dd class="mono">v{PROTOCOL_VERSION}</dd>
          </div>
        </dl>
      </section>

      {props.showShortcuts && (
        <section class="settings-group" aria-labelledby="settings-keys">
          <h3 id="settings-keys" class="section-title">
            Keyboard shortcuts
          </h3>
          <dl class="kv kv-keys">
            {SHORTCUTS.map((s) => (
              <div key={s.keys}>
                <dt>{s.label}</dt>
                <dd>
                  {s.keys.split(' ').map((k) => (
                    <kbd key={k}>{k === 'Mod' ? mod : k}</kbd>
                  ))}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      )}

      {props.onUnpair && (
        <section class="settings-group" aria-labelledby="settings-pairing">
          <h3 id="settings-pairing" class="section-title">
            Pairing
          </h3>
          <p class="card-hint">
            Unpairing deletes this device's access key here. To revoke it on your computer as well,
            remove the device under Paired devices in VS Code.
          </p>
          <div class="settings-actions">
            <button
              type="button"
              class="btn btn-danger btn-small"
              onClick={() => (confirming ? props.onUnpair?.() : setConfirming(true))}
            >
              <Icon name="plug" size={14} />
              {confirming ? 'Unpair now' : 'Unpair this device'}
            </button>
            {confirming && (
              <button
                type="button"
                class="btn btn-ghost btn-small"
                onClick={() => setConfirming(false)}
              >
                Keep paired
              </button>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
