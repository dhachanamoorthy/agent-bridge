import { randomBytes } from 'node:crypto';
import QRCode from 'qrcode';
import * as vscode from 'vscode';
import type { Bridge, Pairing } from '../bridge.js';
import { parseWebviewMessage, renderPairingHtml, type WebviewMessage } from '../pairing-view.js';

/** The single "Pair a device" webview: QR, link, code, devices and revoke buttons. */
export class PairingPanel {
  static #current: PairingPanel | undefined;

  readonly #panel: vscode.WebviewPanel;
  readonly #bridge: Bridge;
  readonly #disposables: vscode.Disposable[] = [];
  #pairing: Pairing | undefined;
  #qr: { link: string; svg: string } | undefined;
  #renders = 0;

  static show(bridge: Bridge): PairingPanel {
    const existing = PairingPanel.#current;
    if (existing) {
      existing.#panel.reveal();
      existing.#ensurePairing();
      void existing.#render();
      return existing;
    }
    const panel = vscode.window.createWebviewPanel(
      'agentBridge.pairing',
      'Agent Bridge: Pair a device',
      vscode.ViewColumn.Active,
      { enableScripts: true, localResourceRoots: [] },
    );
    PairingPanel.#current = new PairingPanel(panel, bridge);
    return PairingPanel.#current;
  }

  /** The visible pairing (tests read the code from here). */
  static get current(): Pairing | undefined {
    const panel = PairingPanel.#current;
    return panel ? panel.#pairing : undefined;
  }

  private constructor(panel: vscode.WebviewPanel, bridge: Bridge) {
    this.#panel = panel;
    this.#bridge = bridge;
    const stop = bridge.onDidChange((state) => {
      if (state.status !== 'running') this.#pairing = undefined;
      else this.#ensurePairing();
      void this.#render();
    });
    this.#disposables.push(
      { dispose: stop },
      panel.onDidDispose(() => this.#dispose()),
      panel.webview.onDidReceiveMessage((msg: unknown) => {
        const parsed = parseWebviewMessage(msg);
        if (parsed) void this.#handle(parsed);
      }),
    );
    this.#ensurePairing();
    void this.#render();
  }

  #ensurePairing(): void {
    if (this.#bridge.state.status !== 'running') return;
    if (this.#pairing && this.#pairing.expiresAt > Date.now()) return;
    this.#pairing = this.#bridge.createPairing();
  }

  async #handle(msg: WebviewMessage): Promise<void> {
    try {
      switch (msg.type) {
        case 'start':
          await vscode.commands.executeCommand('agentBridge.start');
          return;
        case 'newCode':
          this.#pairing = this.#bridge.createPairing();
          break;
        case 'copyLink':
          if (this.#pairing) {
            await vscode.env.clipboard.writeText(this.#pairing.link);
            void vscode.window.showInformationMessage(
              'Pairing link copied. It works once and expires in a few minutes.',
            );
          }
          return;
        case 'revoke':
          this.#bridge.revoke(msg.deviceId);
          return;
        case 'revokeAll':
          await vscode.commands.executeCommand('agentBridge.revokeAll');
          return;
        case 'expired':
          break;
      }
      await this.#render();
    } catch (e) {
      void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
    }
  }

  async #render(): Promise<void> {
    const ticket = ++this.#renders;
    const pairing = this.#pairing;
    let qrSvg: string | undefined;
    if (pairing) {
      if (this.#qr?.link !== pairing.link) {
        const svg = await QRCode.toString(pairing.link, {
          type: 'svg',
          margin: 0,
          errorCorrectionLevel: 'M',
        });
        this.#qr = { link: pairing.link, svg };
      }
      qrSvg = this.#qr?.svg;
    }
    // A newer render started while the QR was being encoded.
    if (ticket !== this.#renders || PairingPanel.#current !== this) return;
    this.#panel.webview.html = renderPairingHtml({
      state: this.#bridge.state,
      pairing,
      qrSvg,
      cspSource: this.#panel.webview.cspSource,
      nonce: randomBytes(16).toString('base64'),
      now: Date.now(),
    });
  }

  #dispose(): void {
    if (PairingPanel.#current === this) PairingPanel.#current = undefined;
    for (const d of this.#disposables.splice(0)) d.dispose();
  }
}
