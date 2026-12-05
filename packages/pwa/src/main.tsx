import { render } from 'preact';
import { loadCredentials } from './state/persist.js';
import { browserSocket } from './transport/transport.js';
import { type Environment, Root } from './ui/root.js';
import './styles/index.css';

/** Keep the browser chrome (`theme-color`) the same colour as the app's header. */
function syncThemeColor(): void {
  const header = document.querySelector('.header') ?? document.body;
  const color = getComputedStyle(header).backgroundColor;
  for (const meta of document.querySelectorAll('meta[name="theme-color"]')) {
    meta.setAttribute('content', color);
  }
}

const darkScheme = window.matchMedia('(prefers-color-scheme: dark)');
darkScheme.addEventListener('change', () => requestAnimationFrame(syncThemeColor));

const env: Environment = {
  storage: window.localStorage,
  connect: browserSocket,
  fetch: window.fetch.bind(window),
  wsUrl: `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`,
  hash: location.hash,
  userAgent: navigator.userAgent,
  clearHash: () => history.replaceState(null, '', location.pathname + location.search),
  onWake(listener) {
    const onVisible = () => {
      if (document.visibilityState === 'visible') listener();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', listener);
    window.addEventListener('pageshow', listener);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', listener);
      window.removeEventListener('pageshow', listener);
    };
  },
  copy: (text) => navigator.clipboard.writeText(text),
  applyTheme(theme) {
    if (theme === 'system') delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = theme;
    requestAnimationFrame(syncThemeColor);
  },
  media(query) {
    const mq = window.matchMedia(query);
    return {
      matches: () => mq.matches,
      subscribe(listener) {
        mq.addEventListener('change', listener);
        return () => mq.removeEventListener('change', listener);
      },
    };
  },
  onKeyDown(listener) {
    document.addEventListener('keydown', listener);
    return () => document.removeEventListener('keydown', listener);
  },
};

// Service workers need a secure context (https or localhost); plain-http LAN/Tailscale URLs skip it.
if (import.meta.env.PROD && 'serviceWorker' in navigator && window.isSecureContext) {
  void navigator.serviceWorker.register('/sw.js').catch(() => {
    // Offline shell is optional; the app works without it.
  });
}

const root = document.getElementById('app');
if (root) render(<Root env={env} initial={loadCredentials(env.storage)} />, root);
