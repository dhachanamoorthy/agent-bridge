import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createLogger, type LogLevel, loadChildAdapter } from '@agent-bridge/server';
import * as vscode from 'vscode';
import { type AgentEntry, bundledAgents, selectAgents } from '../agents.js';
import { Bridge, BridgeError, type Pairing } from '../bridge.js';
import { readSettings } from '../settings.js';
import { statusModel } from '../status.js';
import { PairingPanel } from './pairing-panel.js';
import { createVscodeContext, workspaceInfo } from './workspace.js';

/** Returned from `activate`, for the extension's own integration tests. Not a public API. */
export interface AgentBridgeTestApi {
  bridge: Bridge;
  /** The pairing currently shown in the panel, if any. */
  shownPairing(): Pairing | undefined;
}

const LEVELS: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

function settings() {
  return readSettings((key) => vscode.workspace.getConfiguration('agentBridge').get(key));
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function activate(context: vscode.ExtensionContext): AgentBridgeTestApi {
  const dist = join(context.extensionPath, 'dist');
  const channel = vscode.window.createOutputChannel('Agent Bridge', { log: true });
  // Records arrive already redacted (hard rule 8). The level is read per record so changes apply live.
  const log = createLogger({
    level: 'debug',
    sink: (r) => {
      if (LEVELS[r.level] < LEVELS[settings().logLevel]) return;
      const line = r.fields === undefined ? r.msg : `${r.msg} ${JSON.stringify(r.fields)}`;
      channel[r.level === 'warn' ? 'warn' : r.level](line);
    },
  });

  const logDir = context.storageUri ? join(context.storageUri.fsPath, 'sessions') : undefined;
  const bridge = new Bridge({
    settings,
    workspace: workspaceInfo,
    secrets: context.secrets,
    agents: () => {
      const s = settings();
      return selectAgents(bundledAgents(dist), s.allowedAgents, s.defaultAgent);
    },
    loadAgent: (entry: AgentEntry) =>
      loadChildAdapter({
        module: pathToFileURL(entry.module).href,
        ...(entry.exportName !== undefined ? { exportName: entry.exportName } : {}),
        ...(entry.options !== undefined ? { options: entry.options } : {}),
        workerPath: join(dist, 'worker.mjs'),
        // Inside VS Code, `process.execPath` is Electron; this makes the worker a plain Node process.
        ...(process.versions.electron ? { env: { ELECTRON_RUN_AS_NODE: '1' } } : {}),
        log: log.child({ agent: entry.id }),
      }),
    createContext: (roots) => createVscodeContext(roots, log.child({ component: 'context' })),
    interfaces: networkInterfaces,
    staticDir: join(dist, 'pwa'),
    ...(logDir !== undefined ? { logDir } : {}),
    log,
  });

  const status = vscode.window.createStatusBarItem(
    'agentBridge.status',
    vscode.StatusBarAlignment.Right,
    100,
  );
  status.name = 'Agent Bridge';
  const renderStatus = (): void => {
    const model = statusModel(bridge.state);
    status.text = model.text;
    status.tooltip = model.tooltip;
    status.command = model.command;
    status.backgroundColor = model.error
      ? new vscode.ThemeColor('statusBarItem.errorBackground')
      : undefined;
  };
  renderStatus();
  status.show();

  async function start(showPairing: boolean): Promise<void> {
    try {
      await bridge.start();
      if (showPairing) PairingPanel.show(bridge);
    } catch (e) {
      if (!(e instanceof BridgeError)) log.error('start failed', { error: e });
      const choice = await vscode.window.showErrorMessage(errorText(e), 'Open log');
      if (choice === 'Open log') channel.show();
    }
  }

  const command = (id: string, fn: () => unknown): vscode.Disposable =>
    vscode.commands.registerCommand(id, fn);

  context.subscriptions.push(
    channel,
    status,
    { dispose: bridge.onDidChange(renderStatus) },
    command('agentBridge.start', () => start(true)),
    command('agentBridge.stop', () => bridge.stop()),
    command('agentBridge.showPairing', async () => {
      if (bridge.state.status !== 'running') await start(false);
      PairingPanel.show(bridge);
    }),
    command('agentBridge.revokeAll', async () => {
      if (bridge.state.status !== 'running') {
        void vscode.window.showInformationMessage('Start Agent Bridge to manage devices.');
        return;
      }
      const ok = await vscode.window.showWarningMessage(
        'Revoke every paired device? They will be disconnected and must pair again.',
        { modal: true },
        'Revoke all',
      );
      if (ok === 'Revoke all') bridge.revokeAll();
    }),
    command('agentBridge.chooseDefaultAgent', async () => {
      const current = settings().defaultAgent;
      const pick = await vscode.window.showQuickPick(
        bundledAgents(dist).map((a) => ({
          label: a.label,
          description: a.id === current ? 'current default' : a.id,
          id: a.id,
        })),
        { title: 'Default agent offered on the phone' },
      );
      if (!pick) return;
      await vscode.workspace
        .getConfiguration('agentBridge')
        .update('defaultAgent', pick.id, vscode.ConfigurationTarget.Global);
      if (bridge.state.status === 'running') await bridge.stop().then(() => start(false));
    }),
    command('agentBridge.openLogs', () => channel.show()),
    vscode.workspace.onDidChangeConfiguration(async (e) => {
      if (!e.affectsConfiguration('agentBridge') || bridge.state.status !== 'running') return;
      if (e.affectsConfiguration('agentBridge.logLevel')) return;
      if (e.affectsConfiguration('agentBridge.autoStart')) return;
      const choice = await vscode.window.showInformationMessage(
        'Agent Bridge settings changed. Restart the server to apply them?',
        'Restart',
      );
      if (choice === 'Restart') await bridge.stop().then(() => start(false));
    }),
    vscode.workspace.onDidGrantWorkspaceTrust(() => {
      if (settings().autoStart) void start(false);
    }),
  );

  if (settings().autoStart && vscode.workspace.isTrusted) void start(false);
  disposeBridge = () => bridge.dispose();

  return { bridge, shownPairing: () => PairingPanel.current };
}

let disposeBridge: (() => Promise<void>) | undefined;

export function deactivate(): Promise<void> | undefined {
  return disposeBridge?.();
}
