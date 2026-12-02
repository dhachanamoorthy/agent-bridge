import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFsContextService } from '@agent-bridge/context';
import {
  DeviceRegistry,
  loadChildAdapter,
  type RunningServer,
  SessionManager,
  startServer,
} from '@agent-bridge/server';

export const PWA_DIST = join(dirname(fileURLToPath(import.meta.url)), '../../packages/pwa/dist');

/** Files the context picker can find in the throwaway workspace. */
const WORKSPACE_FILES: Record<string, string> = {
  'src/app.ts': 'export const app = 1;\n',
  'src/util.ts': 'export const util = 2;\n',
  'README.md': '# Fixture workspace\n',
};

export interface Host {
  url: string;
  sessions: SessionManager;
  /** A fresh one-time pairing code. */
  pairingCode(): string;
  /** The server's last stamped `seq` for a session (the source of truth for replay checks). */
  lastSeq(sessionId: string): number;
  close(): Promise<void>;
}

/**
 * The real server (static PWA build, pairing, `/ws`) with the mock agent in a child process — the same
 * wiring the extension will use, minus VS Code. One per Playwright worker.
 */
export async function startHost(opts: { timeScale: number }): Promise<Host> {
  const dir = await mkdtemp(join(tmpdir(), 'ab-e2e-'));
  const cwd = join(dir, 'workspace');
  for (const [path, content] of Object.entries(WORKSPACE_FILES)) {
    await mkdir(dirname(join(cwd, path)), { recursive: true });
    await writeFile(join(cwd, path), content);
  }
  const context = createFsContextService({ roots: [{ name: 'workspace', path: cwd }] });
  const mock = await loadChildAdapter({
    module: import.meta.resolve('@agent-bridge/adapter-mock'),
    exportName: 'createMockAdapter',
    options: { timeScale: opts.timeScale },
  });
  const devices = new DeviceRegistry();
  const sessions = new SessionManager({ adapters: [mock], context, cwd, logDir: dir });
  let server: RunningServer;
  try {
    server = await startServer({
      devices,
      sessions,
      context,
      staticDir: PWA_DIST,
      // Every test pairs a new device from the same address.
      rateLimit: { maxFailures: 1000 },
    });
  } catch (e) {
    await sessions.dispose();
    throw e;
  }
  return {
    url: server.url,
    sessions,
    pairingCode: () => devices.createPairingCode().code,
    lastSeq(sessionId) {
      const sub = sessions.subscribe(sessionId, Number.MAX_SAFE_INTEGER, () => {});
      sub.unsubscribe();
      return sub.lastSeq;
    },
    async close() {
      await server.close();
      await sessions.dispose();
      await rm(dir, { recursive: true, force: true });
    },
  };
}
