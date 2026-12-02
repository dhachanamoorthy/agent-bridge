/**
 * Service worker entry (built to `/sw.js`). Offline shell only: chat history is never cached, and
 * `/api` + `/ws` always bypass it. Logic lives in `strategy.ts`; this file only binds it to the
 * worker globals, which the DOM lib does not describe, hence the minimal local types.
 */
import { CACHE_NAME, respond, SHELL_URL, strategyFor } from './strategy.js';

interface ExtendableEvent extends Event {
  waitUntil(p: Promise<unknown>): void;
}
interface FetchEvent extends ExtendableEvent {
  request: Request;
  respondWith(r: Promise<Response>): void;
}
interface WorkerScope {
  location: Location;
  caches: CacheStorage;
  skipWaiting(): Promise<void>;
  clients: { claim(): Promise<void> };
  addEventListener(type: 'install' | 'activate', fn: (e: ExtendableEvent) => void): void;
  addEventListener(type: 'fetch', fn: (e: FetchEvent) => void): void;
}

const scope = globalThis as unknown as WorkerScope;

scope.addEventListener('install', (e) => {
  e.waitUntil(
    scope.caches
      .open(CACHE_NAME)
      .then((c) => c.add(SHELL_URL))
      .then(() => scope.skipWaiting()),
  );
});

scope.addEventListener('activate', (e) => {
  e.waitUntil(
    scope.caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => scope.caches.delete(k))),
      )
      .then(() => scope.clients.claim()),
  );
});

scope.addEventListener('fetch', (e) => {
  const strategy = strategyFor(e.request, scope.location.origin);
  if (strategy === 'network-only') return;
  e.respondWith(
    respond(e.request, strategy, e.request.mode === 'navigate', {
      fetch: (r) => fetch(r),
      open: () => scope.caches.open(CACHE_NAME),
    }),
  );
});
