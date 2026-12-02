import { describe, expect, it } from 'vitest';
import type { BridgeState } from './bridge.js';
import { escapeHtml, parseWebviewMessage, renderPairingHtml } from './pairing-view.js';

const running = (over: Partial<Extract<BridgeState, { status: 'running' }>> = {}): BridgeState => ({
  status: 'running',
  serverUrl: 'http://100.64.0.1:7420',
  phoneUrl: 'http://100.64.0.1:7420',
  bindKind: 'tailscale',
  localOnly: false,
  agents: [],
  devices: [],
  ...over,
});

const pairing = {
  code: 'ABCD2345',
  expiresAt: 10_000,
  link: 'http://100.64.0.1:7420/#pair=ABCD2345',
};
const render = (state: BridgeState, extra: { now?: number; withPairing?: boolean } = {}) =>
  renderPairingHtml({
    state,
    pairing: extra.withPairing === false ? undefined : pairing,
    qrSvg: '<svg id="qr"></svg>',
    cspSource: 'vscode-resource:',
    nonce: 'n0nce',
    now: extra.now ?? 1_000,
  });

describe('parseWebviewMessage', () => {
  it.each([
    [{ type: 'newCode' }, { type: 'newCode' }],
    [{ type: 'copyLink', extra: 1 }, { type: 'copyLink' }],
    [{ type: 'revokeAll' }, { type: 'revokeAll' }],
    [{ type: 'start' }, { type: 'start' }],
    [{ type: 'expired' }, { type: 'expired' }],
    [
      { type: 'revoke', deviceId: 'd1' },
      { type: 'revoke', deviceId: 'd1' },
    ],
    [{ type: 'revoke' }, undefined],
    [{ type: 'revoke', deviceId: 'x'.repeat(101) }, undefined],
    [{ type: 'eval' }, undefined],
    ['newCode', undefined],
    [null, undefined],
  ])('%j -> %j', (input, expected) => {
    expect(parseWebviewMessage(input)).toEqual(expected);
  });
});

describe('renderPairingHtml', () => {
  it('locks the page down with a nonce CSP', () => {
    const html = render(running());
    expect(html).toContain("default-src 'none'; style-src 'nonce-n0nce'; script-src 'nonce-n0nce'");
    expect(html).toContain('<script nonce="n0nce">');
    expect(html).not.toMatch(/<script(?! nonce)/);
  });

  it('shows the QR, address and code while the code is valid', () => {
    const html = render(running());
    expect(html).toContain('<svg id="qr"></svg>');
    expect(html).toContain('ABCD2345');
    expect(html).toContain('http://100.64.0.1:7420');
    expect(html).toContain('data-action="copyLink"');
    expect(html).not.toContain('role="note"');
  });

  it('offers a new code when there is none or it expired', () => {
    expect(render(running(), { now: 10_000 })).toContain('The code expired.');
    expect(render(running(), { now: 10_000 })).not.toContain('<svg id="qr">');
    expect(render(running(), { withPairing: false })).toContain('Create a one-time code');
  });

  it('warns about loopback-only and plain-LAN addresses', () => {
    expect(render(running({ localOnly: true }))).toContain('only works on this computer');
    expect(render(running({ bindKind: 'lan', phoneUrl: 'http://192.168.1.2:7420' }))).toContain(
      'Plain HTTP',
    );
    expect(render(running({ bindKind: 'explicit', phoneUrl: 'https://box.ts.net' }))).not.toContain(
      'role="note"',
    );
  });

  it('lists devices escaped, with revoke buttons', () => {
    const html = render(
      running({ devices: [{ id: 'd"1', name: '<b>Pixel</b>', createdAt: 0, lastSeenAt: 1 }] }),
    );
    expect(html).toContain('&lt;b&gt;Pixel&lt;/b&gt;');
    expect(html).not.toContain('<b>Pixel</b>');
    expect(html).toContain('data-revoke="d&quot;1"');
    expect(html).toContain('data-action="revokeAll"');
    expect(render(running())).toContain('No paired devices.');
  });

  it('renders stopped, starting and error states', () => {
    expect(render({ status: 'stopped' })).toContain('data-action="start"');
    expect(render({ status: 'starting' })).toContain('Starting');
    const error = render({ status: 'error', message: 'Port <7420> is in use' });
    expect(error).toContain('role="alert"');
    expect(error).toContain('Port &lt;7420&gt; is in use');
  });

  it('escapes every special character', () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe(
      '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;',
    );
  });
});
