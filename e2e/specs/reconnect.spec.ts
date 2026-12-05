import type { Page } from '@playwright/test';
import {
  agentMessages,
  connection,
  expect,
  idle,
  send,
  sessionOf,
  startChat,
  test,
  timeline,
  type Wire,
} from '../harness/fixtures.js';
import type { Host } from '../harness/host.js';

/**
 * Hard rule 4 / invariants: no event is lost or shown twice, however often the socket drops.
 *
 * Wire: every `seq` 1..last reached the page, in order per socket. A `seq` may arrive twice only across a
 * drop — sent on the dying socket but not yet handled by the app when it closed (WebKit does this), then
 * replayed as the first event of the next socket. Anything else means a wrong `sync(afterSeq)`.
 * DOM: the live transcript equals a clean `sync(0)` rebuild after a reload, so the reducer applied each
 * event exactly once.
 */
async function expectLossless(page: Page, host: Host, wire: Wire): Promise<void> {
  const sessionId = sessionOf(wire);
  const last = host.lastSeq(sessionId);
  const own = wire.events.filter((e) => e.sessionId === sessionId);
  const bySocket = new Map<number, number[]>();
  for (const e of own) bySocket.set(e.socket, [...(bySocket.get(e.socket) ?? []), e.seq]);
  for (const seqs of bySocket.values()) expect(seqs).toEqual(seqs.toSorted((a, b) => a - b));

  const seen = new Set(own.map((e) => e.seq));
  const missing = Array.from({ length: last }, (_, i) => i + 1).filter((s) => !seen.has(s));
  const badRepeats = own.filter((e, i) => {
    const earlier = own.slice(0, i).filter((p) => p.seq === e.seq);
    if (earlier.length === 0) return false;
    const replayStart = own.find((p) => p.socket === e.socket)?.seq ?? 0;
    return earlier.length > 1 || earlier[0]?.socket === e.socket || e.seq - replayStart > 2;
  });
  expect({ missing, badRepeats }).toEqual({ missing: [], badRepeats: [] });

  // Playwright's Locator.innerText (rendered text, with line breaks), not the DOM property.
  // biome-ignore lint/performance/useDomNodeTextContent: not a DOM node.
  const live = await timeline(page).innerText();
  await page.reload();
  await expect(connection(page)).toHaveText('Connected');
  await expect(agentMessages(page).first()).toBeVisible();
  await idle(page);
  // Known gap: there is no permission-resolved event, so after a reload a device no longer knows which
  // option it picked (docs/PROGRESS.md). Everything else must match exactly.
  // biome-ignore lint/performance/useDomNodeTextContent: not a DOM node.
  const rebuilt = await timeline(page).innerText();
  expect(rebuilt).toBe(live.replace(/You chose: [^\n]+/g, 'No longer waiting'));
}

const CODE = `export function add(a: number, b: number): number {
  return a + b;
}`;

test('repeated drops mid-stream lose and duplicate nothing', async ({ app, host, wire }) => {
  await startChat(app);
  await send(app, 'slow-stream');
  const answer = agentMessages(app);
  await expect(answer).toContainText('Here is a longer');
  for (let i = 0; i < 4; i++) {
    await wire.drop();
    await expect(connection(app)).toHaveText('Connected');
    await app.waitForTimeout(300);
  }
  await expect(answer).toContainText('the stream is complete.', { timeout: 20_000 });
  await idle(app);
  expect(wire.sockets).toBeGreaterThanOrEqual(5);
  await expect(answer.locator('pre code')).toHaveText(CODE);
  await expectLossless(app, host, wire);
});

test('a longer outage catches up on everything missed; Retry reconnects at once', async ({
  app,
  host,
  wire,
}) => {
  await startChat(app);
  await send(app, 'slow-stream');
  await expect(agentMessages(app)).toContainText('Here is a longer');
  wire.hold(true);
  await wire.drop();
  await expect(connection(app)).toHaveText('Reconnecting…');
  // The banner says what is happening and when the next attempt is.
  await expect(app.getByText(/Can't reach your computer\. Retrying( in \d+s|…)/)).toBeVisible();
  // The agent keeps streaming while the phone is away.
  await app.waitForTimeout(2_000);
  wire.hold(false);
  await app.getByRole('button', { name: 'Retry' }).click();
  await expect(connection(app)).toHaveText('Connected');
  await expect(agentMessages(app)).toContainText('the stream is complete.', { timeout: 20_000 });
  await idle(app);
  await expect(agentMessages(app).locator('pre code')).toHaveText(CODE);
  await expectLossless(app, host, wire);
});

test('a pending permission survives a reconnect and is answered once', async ({
  app,
  host,
  wire,
}) => {
  await startChat(app);
  await send(app, 'permission-storm');
  for (let i = 0; i < 5; i++) {
    const pending = timeline(app).locator('.perm-pending');
    await expect(pending).toHaveCount(1);
    if (i % 2 === 0) {
      await wire.drop();
      await expect(connection(app)).toHaveText('Connected');
      await expect(pending).toHaveCount(1);
    }
    await pending.getByRole('button', { name: /allow/i }).first().click();
    await expect(timeline(app).locator('.card-permission').nth(i)).toContainText('You chose');
  }
  await expect(agentMessages(app).last()).toContainText('All commands handled.');
  await idle(app);
  await expect(timeline(app).locator('.card-permission')).toHaveCount(5);
  await expect(timeline(app).locator('.card-tool')).toHaveCount(5);
  await expectLossless(app, host, wire);
});
