import type { DeviceInfo } from '@agent-bridge/server';
import type { BridgeState, Pairing } from './bridge.js';

/** Messages the pairing webview may post. Anything else is ignored. */
export type WebviewMessage =
  | { type: 'newCode' }
  | { type: 'copyLink' }
  | { type: 'revoke'; deviceId: string }
  | { type: 'revokeAll' }
  | { type: 'start' }
  /** The page's countdown reached the code's expiry: re-render. */
  | { type: 'expired' };

export function parseWebviewMessage(msg: unknown): WebviewMessage | undefined {
  if (typeof msg !== 'object' || msg === null) return undefined;
  const m = msg as Record<string, unknown>;
  switch (m.type) {
    case 'newCode':
    case 'copyLink':
    case 'revokeAll':
    case 'start':
    case 'expired':
      return { type: m.type };
    case 'revoke':
      return typeof m.deviceId === 'string' && m.deviceId.length <= 100
        ? { type: 'revoke', deviceId: m.deviceId }
        : undefined;
    default:
      return undefined;
  }
}

export function escapeHtml(text: string): string {
  return text.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c,
  );
}

export interface PairingViewInput {
  state: BridgeState;
  pairing?: Pairing | undefined;
  /** QR for `pairing.link`, as trusted SVG markup from the QR encoder. */
  qrSvg?: string | undefined;
  /** `webview.cspSource`. */
  cspSource: string;
  nonce: string;
  now: number;
}

function formatTime(ms: number | undefined): string {
  return ms === undefined ? 'never' : new Date(ms).toLocaleString();
}

function devicesHtml(devices: readonly DeviceInfo[]): string {
  if (devices.length === 0) return '<p class="muted">No paired devices.</p>';
  const rows = devices
    .map(
      (d) => `<li>
  <div><strong>${escapeHtml(d.name)}</strong>
  <span class="muted">paired ${escapeHtml(formatTime(d.createdAt))} · last seen ${escapeHtml(formatTime(d.lastSeenAt))}</span></div>
  <button class="secondary" data-revoke="${escapeHtml(d.id)}" aria-label="Revoke ${escapeHtml(d.name)}">Revoke</button>
</li>`,
    )
    .join('\n');
  return `<ul class="devices">${rows}</ul>
<button class="danger" data-action="revokeAll">Revoke all devices</button>`;
}

function bodyHtml(input: PairingViewInput): string {
  const { state, pairing } = input;
  switch (state.status) {
    case 'stopped':
      return `<p>Agent Bridge is stopped.</p><button data-action="start">Start Agent Bridge</button>`;
    case 'starting':
      return '<p>Starting…</p>';
    case 'error':
      return `<p class="error" role="alert">${escapeHtml(state.message)}</p>
<button data-action="start">Try again</button>`;
    case 'running': {
      const warning = state.localOnly
        ? `<p class="warn" role="note">This address only works on this computer. To reach it from your phone,
run Tailscale (then restart Agent Bridge) or set <code>agentBridge.pairingUrl</code>.</p>`
        : state.phoneUrl.startsWith('http://') && state.bindKind !== 'tailscale'
          ? `<p class="warn" role="note">Plain HTTP on this network: anyone on it can watch the traffic.
Prefer Tailscale.</p>`
          : '';
      const expired = !pairing || pairing.expiresAt <= input.now;
      const pairingBlock = expired
        ? `<p>${pairing ? 'The code expired.' : 'Create a one-time code to pair a phone.'}</p>
<button data-action="newCode">New pairing code</button>`
        : `<div class="qr" role="img" aria-label="QR code for the pairing link">${input.qrSvg ?? ''}</div>
<p>Scan with your phone's camera, or open <code>${escapeHtml(state.phoneUrl)}</code> and enter:</p>
<p class="code" aria-label="Pairing code">${escapeHtml(pairing.code)}</p>
<p class="muted">One use only · expires <time data-expires="${pairing.expiresAt}">${escapeHtml(new Date(pairing.expiresAt).toLocaleTimeString())}</time></p>
<div class="row"><button data-action="copyLink">Copy link</button>
<button class="secondary" data-action="newCode">New code</button></div>`;
      return `${warning}
<section aria-labelledby="pair-h"><h2 id="pair-h">Pair a device</h2>${pairingBlock}</section>
<section aria-labelledby="dev-h"><h2 id="dev-h">Paired devices</h2>${devicesHtml(state.devices)}</section>`;
    }
  }
}

/** The whole webview document. Scripts run only with `nonce`; nothing loads from the network. */
export function renderPairingHtml(input: PairingViewInput): string {
  const n = escapeHtml(input.nonce);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${n}'; script-src 'nonce-${n}'; img-src ${escapeHtml(input.cspSource)} data:;">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Agent Bridge: Pair a device</title>
<style nonce="${n}">
body { font-family: var(--vscode-font-family); color: var(--vscode-foreground); padding: 0 20px 20px; max-width: 520px; }
h1 { font-size: 1.4em; } h2 { font-size: 1.1em; margin-top: 1.6em; }
button { font: inherit; color: var(--vscode-button-foreground); background: var(--vscode-button-background); border: 0; padding: 6px 12px; border-radius: 2px; cursor: pointer; }
button:hover { background: var(--vscode-button-hoverBackground); }
button:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 2px; }
button.secondary { color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); }
button.danger { margin-top: 8px; }
.qr { background: #fff; padding: 12px; width: 240px; height: 240px; border-radius: 4px; }
.qr svg { width: 100%; height: 100%; }
.code { font-family: var(--vscode-editor-font-family); font-size: 1.6em; letter-spacing: 0.15em; margin: 0.3em 0; }
.muted { color: var(--vscode-descriptionForeground); }
.warn { border-left: 3px solid var(--vscode-editorWarning-foreground); padding-left: 8px; }
.error { color: var(--vscode-errorForeground); }
.row { display: flex; gap: 8px; }
.devices { list-style: none; padding: 0; }
.devices li { display: flex; justify-content: space-between; align-items: center; gap: 12px; padding: 6px 0; border-bottom: 1px solid var(--vscode-widget-border, transparent); }
.devices span { display: block; font-size: 0.9em; }
</style>
</head>
<body>
<h1>Agent Bridge</h1>
${bodyHtml(input)}
<script nonce="${n}">
const vscode = acquireVsCodeApi();
document.addEventListener('click', (e) => {
  const el = e.target instanceof Element ? e.target.closest('button') : null;
  if (!el) return;
  if (el.dataset.revoke) vscode.postMessage({ type: 'revoke', deviceId: el.dataset.revoke });
  else if (el.dataset.action) vscode.postMessage({ type: el.dataset.action });
});
const t = document.querySelector('time[data-expires]');
if (t) {
  const at = Number(t.dataset.expires);
  const timer = setInterval(() => {
    if (Date.now() >= at) { clearInterval(timer); vscode.postMessage({ type: 'expired' }); }
  }, 1000);
}
</script>
</body>
</html>`;
}
