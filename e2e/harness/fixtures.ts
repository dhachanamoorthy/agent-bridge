import { test as base, expect, type Page, type WebSocketRoute } from '@playwright/test';
import { type Host, startHost } from './host.js';

/** One server→page `event` frame as the page received it. */
export interface WireEvent {
  /** Which socket (0, 1, …) delivered it; a new socket starts after every drop. */
  socket: number;
  sessionId: string;
  seq: number;
  type: string;
}

/**
 * Sits between the page and `/ws` (Playwright `routeWebSocket`): records every event frame forwarded to
 * the page and can cut the connection, like a phone losing signal. Installed before the app loads.
 */
export interface Wire {
  events: WireEvent[];
  /** Sockets opened so far. */
  readonly sockets: number;
  /** Close the page's current socket (the server side closes with it). */
  drop(): Promise<void>;
  /** While held, server frames are not forwarded and the page's socket is dropped as it opens. */
  hold(on: boolean): void;
}

interface WorkerFixtures {
  host: Host;
}

interface TestFixtures {
  /** Route `/ws` through `wire`. Off for specs that need the browser's own network (offline). */
  tap: boolean;
  wire: Wire;
  /** A page paired with the host and showing "Connected". */
  app: Page;
}

function parseEvent(text: string): Omit<WireEvent, 'socket'> | undefined {
  try {
    const msg: unknown = JSON.parse(text);
    if (typeof msg !== 'object' || msg === null) return undefined;
    const { sessionId, seq, type } = msg as Record<string, unknown>;
    if (typeof sessionId !== 'string' || typeof seq !== 'number' || typeof type !== 'string') {
      return undefined;
    }
    return { sessionId, seq, type };
  } catch {
    return undefined;
  }
}

export const test = base.extend<TestFixtures, WorkerFixtures>({
  host: [
    // biome-ignore lint/correctness/noEmptyPattern: Playwright fixtures must destructure their deps.
    async ({}, use) => {
      // Slow enough to watch streams arrive and to drop sockets mid-turn, fast enough for CI.
      const host = await startHost({ timeScale: 0.5 });
      await use(host);
      await host.close();
    },
    { scope: 'worker' },
  ],

  baseURL: async ({ host }, use) => {
    await use(host.url);
  },

  tap: [true, { option: true }],

  wire: async ({ page, tap }, use) => {
    const events: WireEvent[] = [];
    let current: WebSocketRoute | undefined;
    let sockets = 0;
    let held = false;
    if (tap)
      await page.routeWebSocket('**/ws', (ws) => {
        const socket = sockets++;
        current = ws;
        if (held) {
          void ws.close({ code: 1001, reason: 'held' });
          return;
        }
        const server = ws.connectToServer();
        server.onMessage((m) => {
          if (held || typeof m !== 'string') return;
          const e = parseEvent(m);
          if (e) events.push({ socket, ...e });
          ws.send(m);
        });
        ws.onClose(
          (code, reason) => void server.close({ code: code ?? 1000, reason: reason ?? '' }),
        );
        server.onClose(
          (code, reason) => void ws.close({ code: code ?? 1000, reason: reason ?? '' }),
        );
      });
    await use({
      events,
      get sockets() {
        return sockets;
      },
      async drop() {
        await current?.close({ code: 1001, reason: 'e2e drop' });
      },
      hold(on) {
        held = on;
      },
    });
  },

  app: async ({ page, host, wire: _wire }, use) => {
    await page.goto(`/#pair=${host.pairingCode()}`);
    await page.getByRole('button', { name: 'Pair', exact: true }).click();
    await expect(connection(page)).toHaveText('Connected');
    await use(page);
  },
});

export { expect };

export function connection(page: Page) {
  return page.locator('header output');
}

/** From the home screen, start a chat with the mock agent. */
export async function startChat(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Mock agent' }).click();
  await expect(page.getByPlaceholder('Ask the agent…')).toBeVisible();
}

/**
 * Wait until no sheet/drawer is modal. A `<dialog>` closes in an effect after the tap that closes it,
 * and until then the rest of the page is inert (typing would go nowhere).
 */
export async function sheetsClosed(page: Page): Promise<void> {
  await expect(page.locator('dialog[open]')).toHaveCount(0);
}

/** Send a prompt and wait until the host accepted it (the draft is cleared only then). */
export async function send(page: Page, text: string): Promise<void> {
  const box = page.getByPlaceholder('Ask the agent…');
  await box.fill(text);
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(box).toHaveValue('');
}

/** The session id the page is viewing, taken from the wire. */
export function sessionOf(wire: Wire): string {
  const id = wire.events[0]?.sessionId;
  if (!id) throw new Error('no session events seen yet');
  return id;
}

export function timeline(page: Page) {
  return page.getByRole('list', { name: 'Conversation' });
}

export function agentMessages(page: Page) {
  return timeline(page).locator('.msg-assistant');
}

/**
 * Wait until the turn ended: no busy status line and Send (not Stop) in the composer. Call it only after
 * the turn visibly started or produced its last output: right after `send` it can pass before the
 * agent's first status arrives.
 */
export async function idle(page: Page): Promise<void> {
  await expect(page.locator('.status-thinking, .status-running')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Stop' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Send' })).toBeVisible();
}
