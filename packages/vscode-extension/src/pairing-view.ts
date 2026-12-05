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

/** `just now`, `5m ago`, `3h ago`, `2d ago`, else a date. */
export function ago(ms: number | undefined, now: number): string {
  if (ms === undefined) return 'never';
  const d = Math.max(0, now - ms);
  if (d < 60_000) return 'just now';
  if (d < 3_600_000) return `${Math.floor(d / 60_000)}m ago`;
  if (d < 86_400_000) return `${Math.floor(d / 3_600_000)}h ago`;
  if (d < 7 * 86_400_000) return `${Math.floor(d / 86_400_000)}d ago`;
  return new Date(ms).toLocaleDateString();
}

/** `m:ss` until `at`. */
function countdown(at: number, now: number): string {
  const s = Math.max(0, Math.ceil((at - now) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Codicon-like inline icons (no network: the CSP allows none). */
const ICONS = {
  copy: '<path d="M5.5 5.5h7v7h-7zM10.5 5.5v-2h-7v7h2"/>',
  refresh: '<path d="M13 8a5 5 0 1 1-1.5-3.5M13 2.5v3h-3"/>',
  device:
    '<path d="M5 1.5h6a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1zM7 12.5h2"/>',
  warn: '<path d="M8 2.5 14 13.5H2zM8 6.5v3M8 11.5v.01"/>',
  error: '<path d="M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12zM6 6l4 4m0-4-4 4"/>',
  play: '<path d="M5 3.5v9l7-4.5z"/>',
  info: '<path d="M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12zM8 7.5v4M8 5v.01"/>',
} as const;

function icon(name: keyof typeof ICONS): string {
  return `<svg class="icon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>`;
}

function devicesHtml(devices: readonly DeviceInfo[], now: number): string {
  if (devices.length === 0) {
    return `<p class="empty muted">No paired devices. Pair a phone above; it shows up here.</p>`;
  }
  const rows = devices
    .map(
      (d) => `<li>
  <span class="device-icon">${icon('device')}</span>
  <div class="device-text"><strong>${escapeHtml(d.name)}</strong>
  <span class="muted">paired ${escapeHtml(ago(d.createdAt, now))} · last seen ${escapeHtml(ago(d.lastSeenAt, now))}</span></div>
  <button class="link" data-revoke="${escapeHtml(d.id)}" aria-label="Revoke ${escapeHtml(d.name)}">Revoke</button>
</li>`,
    )
    .join('\n');
  return `<ul class="devices">${rows}</ul>
<button class="secondary danger" data-action="revokeAll">Revoke all devices</button>`;
}

function codeHtml(code: string): string {
  const cells = [...code]
    .map(
      (c, i) =>
        `${i > 0 && i % 4 === 0 ? '<span class="gap"></span>' : ''}<span>${escapeHtml(c)}</span>`,
    )
    .join('');
  return `<div class="code" role="group" aria-label="Pairing code"><span class="sr-only">${escapeHtml(code)}</span><span class="cells" aria-hidden="true">${cells}</span></div>`;
}

function bodyHtml(input: PairingViewInput): string {
  const { state, pairing } = input;
  switch (state.status) {
    case 'stopped':
      return `<div class="state"><p><span class="dot"></span>Agent Bridge is stopped.</p>
<button data-action="start">${icon('play')}Start Agent Bridge</button></div>`;
    case 'starting':
      return '<div class="state"><p role="status"><span class="spinner" aria-hidden="true"></span>Starting…</p></div>';
    case 'error':
      return `<div class="state"><p class="error" role="alert">${icon('error')}<span>${escapeHtml(state.message)}</span></p>
<button data-action="start">Try again</button></div>`;
    case 'running': {
      const warning = state.tunnel
        ? `<p class="note" role="note">${icon('info')}<span>${
            state.tunnel === 'cloudflare-quick'
              ? 'Public through a Cloudflare quick tunnel. Its address changes every time Agent Bridge starts, so phones pair again after a restart.'
              : 'Public through your server over SSH.'
          } Anyone can open this address, but only devices you pair get in.</span></p>`
        : state.localOnly
          ? `<p class="warn" role="note">${icon('warn')}<span>This address only works on this computer. To reach it from your phone,
run Tailscale (then restart Agent Bridge), turn on <code>agentBridge.tunnel</code>, or set <code>agentBridge.pairingUrl</code>.</span></p>`
          : state.phoneUrl.startsWith('http://') && state.bindKind !== 'tailscale'
            ? `<p class="warn" role="note">${icon('warn')}<span>Plain HTTP on this network: anyone on it can watch the traffic.
Prefer Tailscale.</span></p>`
            : '';
      const expired = !pairing || pairing.expiresAt <= input.now;
      const pairingBlock = expired
        ? `<div class="empty-pair"><p class="muted">${pairing ? 'The code expired.' : 'Create a one-time code to pair a phone.'}</p>
<button data-action="newCode">New pairing code</button></div>`
        : `<div class="pair">
<div class="qr" role="img" aria-label="QR code for the pairing link">${input.qrSvg ?? ''}</div>
<div class="pair-text">
<ol class="steps">
<li>Scan the QR code with your phone's camera.</li>
<li>Or open <code>${escapeHtml(state.phoneUrl)}</code> and enter:</li>
</ol>
${codeHtml(pairing.code)}
<p class="muted small">One use only · expires in <time data-expires="${pairing.expiresAt}">${countdown(pairing.expiresAt, input.now)}</time></p>
<div class="row"><button data-action="copyLink" data-copied="Copied">${icon('copy')}<span>Copy link</span></button>
<button class="secondary" data-action="newCode">${icon('refresh')}<span>New code</span></button></div>
</div>
</div>`;
      return `<p class="status"><span class="dot ok"></span>Running on <code>${escapeHtml(state.phoneUrl)}</code></p>
${warning}
<section aria-labelledby="pair-h"><h2 id="pair-h">Pair a device</h2>${pairingBlock}</section>
<section aria-labelledby="dev-h"><h2 id="dev-h">Paired devices${state.devices.length ? ` <span class="count">${state.devices.length}</span>` : ''}</h2>${devicesHtml(state.devices, input.now)}</section>`;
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
body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); padding: 8px 24px 24px; max-width: 640px; line-height: 1.5; }
h1 { font-size: 1.35em; font-weight: 600; margin: 16px 0 4px; }
h2 { font-size: 11px; font-weight: 600; letter-spacing: .06em; text-transform: uppercase; color: var(--vscode-descriptionForeground); margin: 28px 0 10px; display: flex; align-items: center; gap: 6px; }
p { margin: 0 0 8px; }
code { font-family: var(--vscode-editor-font-family); font-size: .95em; background: var(--vscode-textCodeBlock-background); padding: 1px 4px; border-radius: 3px; }
.icon { flex: none; }
button { font: inherit; display: inline-flex; align-items: center; gap: 6px; color: var(--vscode-button-foreground); background: var(--vscode-button-background); border: 1px solid var(--vscode-button-border, transparent); padding: 4px 12px; min-height: 26px; border-radius: 2px; cursor: pointer; }
button:hover { background: var(--vscode-button-hoverBackground); }
button:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 2px; }
button.secondary { color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); }
button.secondary:hover { background: var(--vscode-button-secondaryHoverBackground); }
button.link { background: none; border: none; padding: 2px 4px; min-height: 0; color: var(--vscode-textLink-foreground); }
button.link:hover { text-decoration: underline; background: none; }
button.danger { margin-top: 12px; color: var(--vscode-errorForeground); }
.muted { color: var(--vscode-descriptionForeground); }
.small { font-size: .92em; }
.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.status { display: flex; align-items: center; gap: 8px; color: var(--vscode-descriptionForeground); }
.dot { width: 8px; height: 8px; border-radius: 50%; background: var(--vscode-descriptionForeground); display: inline-block; flex: none; }
.dot.ok { background: var(--vscode-testing-iconPassed, #73c991); }
.state p { display: flex; align-items: center; gap: 8px; margin: 16px 0 12px; }
.spinner { width: 14px; height: 14px; border-radius: 50%; border: 2px solid var(--vscode-progressBar-background); border-right-color: transparent; animation: spin .8s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
.warn, .error, .note { display: flex; gap: 8px; align-items: flex-start; padding: 8px 10px; border-radius: 3px; }
.warn { background: var(--vscode-inputValidation-warningBackground); border: 1px solid var(--vscode-inputValidation-warningBorder); }
.warn .icon { color: var(--vscode-editorWarning-foreground); margin-top: 2px; }
.note { background: var(--vscode-inputValidation-infoBackground); border: 1px solid var(--vscode-inputValidation-infoBorder); }
.note .icon { color: var(--vscode-editorInfo-foreground); margin-top: 2px; }
.error { color: var(--vscode-errorForeground); background: var(--vscode-inputValidation-errorBackground); border: 1px solid var(--vscode-inputValidation-errorBorder); }
.pair { display: flex; flex-wrap: wrap; gap: 20px; align-items: flex-start; padding: 16px; border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border)); border-radius: 6px; background: var(--vscode-sideBar-background, transparent); }
.qr { background: #fff; padding: 10px; width: 200px; height: 200px; border-radius: 6px; flex: none; }
.qr svg { width: 100%; height: 100%; display: block; }
.pair-text { flex: 1; min-width: 220px; }
.steps { margin: 0 0 12px; padding-left: 1.2em; }
.steps li { margin-bottom: 4px; }
.code .cells { display: flex; gap: 4px; margin: 4px 0 8px; }
.code .cells > span:not(.gap) { display: grid; place-items: center; width: 1.6em; height: 2em; font-family: var(--vscode-editor-font-family); font-size: 1.5em; font-weight: 600; border: 1px solid var(--vscode-input-border, var(--vscode-widget-border)); background: var(--vscode-input-background); border-radius: 4px; }
.code .gap { width: 8px; }
.row { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
.empty-pair { padding: 16px; border: 1px dashed var(--vscode-widget-border, var(--vscode-panel-border)); border-radius: 6px; }
.count { font-family: var(--vscode-editor-font-family); letter-spacing: 0; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); border-radius: 10px; padding: 0 6px; }
.devices { list-style: none; padding: 0; margin: 0; border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border)); border-radius: 6px; }
.devices li { display: flex; align-items: center; gap: 10px; padding: 8px 12px; }
.devices li + li { border-top: 1px solid var(--vscode-widget-border, var(--vscode-panel-border)); }
.devices li:hover { background: var(--vscode-list-hoverBackground); }
.device-icon { color: var(--vscode-descriptionForeground); display: grid; }
.device-text { flex: 1; min-width: 0; }
.device-text span { display: block; font-size: .92em; }
@media (prefers-reduced-motion: reduce) { .spinner { animation: none; } }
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
  const label = el.dataset.copied ? el.querySelector('span') : null;
  if (label) {
    const was = label.textContent;
    label.textContent = el.dataset.copied;
    setTimeout(() => { label.textContent = was; }, 1500);
  }
});
const t = document.querySelector('time[data-expires]');
if (t) {
  const at = Number(t.dataset.expires);
  const tick = () => {
    const s = Math.max(0, Math.ceil((at - Date.now()) / 1000));
    t.textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
    return s;
  };
  const timer = setInterval(() => {
    if (tick() <= 0) { clearInterval(timer); vscode.postMessage({ type: 'expired' }); }
  }, 1000);
}
</script>
</body>
</html>`;
}
