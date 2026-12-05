import { spawn } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { homedir, networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createLogger, type LogLevel, loadChildAdapter } from '@agent-bridge/server';
import * as vscode from 'vscode';
import { type AgentEntry, bundledAgents, selectAgents, workerEnv } from '../agents.js';
import { Bridge, BridgeError, type Pairing } from '../bridge.js';
import { findClaudeExecutable } from '../claude-cli.js';
import { ensureCloudflared } from '../cloudflared-download.js';
import { offerRestart, readSettings } from '../settings.js';
import { statusModel } from '../status.js';
import { findTunnelBinary, startTunnel, type TunnelSettings, tunnelCommand } from '../tunnel.js';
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

function isExecutable(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

function findClaude(configured: string | undefined) {
  return findClaudeExecutable({
    ...(configured !== undefined ? { configured } : {}),
    path: process.env.PATH,
    platform: process.platform,
    home: homedir(),
    isExecutable,
  });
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

  /**
   * `ssh`, or `cloudflared` from the configured path, PATH or the usual install folders. When none is
   * installed, a pinned, checksum-verified cloudflared is downloaded on first use (ADR 0011).
   */
  async function tunnelBinary(cfg: TunnelSettings): Promise<string> {
    const configured = cfg.kind === 'cloudflare-quick' ? cfg.cloudflaredPath : undefined;
    const found = findTunnelBinary({
      name: cfg.kind === 'ssh' ? 'ssh' : 'cloudflared',
      configured,
      path: process.env.PATH,
      platform: process.platform,
      isExecutable,
    });
    if (found.ok) return found.path;
    if (cfg.kind === 'ssh' || configured) throw new BridgeError(found.message);
    return ensureCloudflared({
      storageDir: context.globalStorageUri.fsPath,
      platform: process.platform,
      arch: process.arch,
      log: log.child({ component: 'cloudflared' }),
      isExecutable,
      confirm: async ({ version }) =>
        (await vscode.window.showInformationMessage(
          `The Cloudflare quick tunnel needs cloudflared, which is not installed. Download cloudflared ${version} from Cloudflare's GitHub releases (20–55 MB)?`,
          {
            modal: true,
            detail:
              "It is checked against a pinned checksum and kept in Agent Bridge's storage. Installing cloudflared yourself (e.g. brew install cloudflared) also works.",
          },
          'Download',
        )) === 'Download',
      withProgress: (task) =>
        Promise.resolve(
          vscode.window.withProgress(
            {
              location: vscode.ProgressLocation.Notification,
              title: 'Agent Bridge: downloading cloudflared…',
            },
            task,
          ),
        ),
    });
  }

  const logDir = context.storageUri ? join(context.storageUri.fsPath, 'sessions') : undefined;
  // Set while Choose Default Agent writes the setting (it restarts by itself).
  let writingDefaultAgent = false;
  const withEnv = (env: Record<string, string> | undefined) => (env ? { env } : {});
  const bridge = new Bridge({
    settings,
    workspace: workspaceInfo,
    secrets: context.secrets,
    agents: () => {
      const s = settings();
      const claude = findClaude(s.claudeCodePath);
      if (claude.ok) log.info('claude code cli found', { path: claude.path });
      else log.warn('claude code cli not found', { searched: claude.searched });
      const all = bundledAgents(dist, {
        ...(claude.ok ? { claudeExecutable: claude.path } : {}),
        mock: s.enableMockAgent,
        acp: s.acpAgents,
      });
      const picked = selectAgents(all, s.allowedAgents, s.defaultAgent);
      if (picked.length === 0 && !claude.ok) throw new BridgeError(claude.message);
      return picked;
    },
    loadAgent: (entry: AgentEntry) =>
      loadChildAdapter({
        module: pathToFileURL(entry.module).href,
        ...(entry.exportName !== undefined ? { exportName: entry.exportName } : {}),
        ...(entry.options !== undefined ? { options: entry.options } : {}),
        workerPath: join(dist, 'worker.mjs'),
        // Inside VS Code, `process.execPath` is Electron; ELECTRON_RUN_AS_NODE makes the worker plain Node.
        ...withEnv(workerEnv(entry, process.env, Boolean(process.versions.electron))),
        ...(entry.startTimeoutMs !== undefined ? { startTimeoutMs: entry.startTimeoutMs } : {}),
        log: log.child({ agent: entry.id }),
      }),
    createContext: (roots) => createVscodeContext(roots, log.child({ component: 'context' })),
    interfaces: networkInterfaces,
    startTunnel: async (cfg, port, hooks) => {
      const binary = await tunnelBinary(cfg);
      return startTunnel(tunnelCommand(cfg, port, binary), {
        spawn: (command, args) =>
          spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }),
        log: log.child({ component: 'tunnel' }),
        onUrl: hooks.onUrl,
      });
    },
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
      // Every agent this build ships, whether or not its CLI is installed yet.
      const all = bundledAgents(dist, {
        claudeExecutable: 'claude',
        mock: true,
        acp: settings().acpAgents,
      });
      const pick = await vscode.window.showQuickPick(
        all.map((a) => ({
          label: a.label,
          description: a.id === current ? 'current default' : a.id,
          id: a.id,
        })),
        { title: 'Default agent offered on the phone' },
      );
      if (!pick) return;
      writingDefaultAgent = true;
      try {
        await vscode.workspace
          .getConfiguration('agentBridge')
          .update('defaultAgent', pick.id, vscode.ConfigurationTarget.Global);
        if (bridge.state.status === 'running') await bridge.stop().then(() => start(false));
      } finally {
        writingDefaultAgent = false;
      }
    }),
    command('agentBridge.openLogs', () => channel.show()),
    vscode.workspace.onDidChangeConfiguration(async (e) => {
      if (bridge.state.status !== 'running') return;
      if (!offerRestart((s) => e.affectsConfiguration(s), writingDefaultAgent)) return;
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
