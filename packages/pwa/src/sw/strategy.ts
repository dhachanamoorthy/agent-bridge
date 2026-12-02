/** Bump to drop every cached file on the next activation. */
export const CACHE_NAME = 'agent-bridge-shell-v1';

/** Precached on install: the app shell (the server answers `/` with `index.html`). */
export const SHELL_URL = '/';

export type Strategy = 'network-only' | 'network-first' | 'cache-first';

/**
 * How the service worker answers a request. Only the offline shell is cached: hashed `/assets/` files
 * cache-first (they are immutable), navigations and other same-origin files network-first. The API,
 * WebSocket and anything cross-origin or non-GET always go to the network and are never stored.
 */
export function strategyFor(req: { url: string; method: string }, origin: string): Strategy {
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== origin) return 'network-only';
  const path = url.pathname;
  if (path.startsWith('/api/') || path === '/api' || path === '/ws' || path.startsWith('/ws/')) {
    return 'network-only';
  }
  if (path.startsWith('/assets/')) return 'cache-first';
  return 'network-first';
}

/** Minimal Cache Storage surface the handlers need (injected so they are unit-testable). */
interface CacheLike {
  match(req: Request | string): Promise<Response | undefined>;
  put(req: Request | string, res: Response): Promise<void>;
}

export interface HandlerDeps {
  fetch(req: Request): Promise<Response>;
  open(): Promise<CacheLike>;
}

/** Answer one request according to its strategy. Never caches error responses. */
export async function respond(
  req: Request,
  strategy: Exclude<Strategy, 'network-only'>,
  navigate: boolean,
  deps: HandlerDeps,
): Promise<Response> {
  const cache = await deps.open();
  if (strategy === 'cache-first') {
    const hit = await cache.match(req);
    if (hit) return hit;
    const res = await deps.fetch(req);
    if (res.ok) await cache.put(req, res.clone());
    return res;
  }
  try {
    const res = await deps.fetch(req);
    if (res.ok) await cache.put(navigate ? SHELL_URL : req, res.clone());
    return res;
  } catch (e) {
    const hit = (await cache.match(req)) ?? (navigate ? await cache.match(SHELL_URL) : undefined);
    if (hit) return hit;
    throw e;
  }
}
