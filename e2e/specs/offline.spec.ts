import { connection, expect, test } from '../harness/fixtures.js';

// Covers `main.tsx` (SW registration, wake listeners) and `sw/sw.ts`, which unit tests cannot reach.
// The socket tap would bypass the browser's network emulation, so it is off here.
test.use({ serviceWorkers: 'allow', tap: false });

test('the offline shell loads without a network and reconnects when back online', async ({
  app,
  context,
}) => {
  await app.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  // The first load was not yet controlled; reload so the shell's assets go through (and into) the SW.
  await app.reload();
  await expect(connection(app)).toHaveText('Connected');
  await expect
    .poll(() => app.evaluate(() => Boolean(navigator.serviceWorker.controller)))
    .toBe(true);

  await context.setOffline(true);
  await app.reload();
  await expect(app.getByRole('button', { name: 'Chats' })).toBeVisible();
  // HTTP really is offline (the API is never served from the cache). WebKit's network emulation does
  // not cover WebSockets, so the socket state is not asserted here.
  const api = await app.evaluate(() =>
    fetch('/api/pair', { method: 'POST' }).then(
      () => 'reached',
      () => 'failed',
    ),
  );
  expect(api).toBe('failed');
  const cached = await app.evaluate(async () => {
    const keys = await caches.keys();
    const urls: string[] = [];
    for (const k of keys) {
      for (const r of await (await caches.open(k)).keys()) urls.push(new URL(r.url).pathname);
    }
    return urls;
  });
  // The shell (and static files such as the manifest); never the API or the socket.
  expect(cached).toContain('/');
  expect(cached.filter((p) => p.startsWith('/api') || p.startsWith('/ws'))).toEqual([]);

  await context.setOffline(false);
  await expect(connection(app)).toHaveText('Connected');
});
