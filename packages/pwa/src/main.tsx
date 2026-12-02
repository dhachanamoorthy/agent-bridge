import { render } from 'preact';
import { loadCredentials } from './state/persist.js';
import { browserSocket } from './transport/transport.js';
import { type Environment, Root } from './ui/root.js';
import './styles.css';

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
