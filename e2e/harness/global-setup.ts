import { existsSync } from 'node:fs';
import { PWA_DIST } from './host.js';

/**
 * The specs serve the built PWA; build it first (`pnpm test:e2e` does). Checked here, when tests run,
 * not when the config is loaded: tools that only read the config (knip in `pnpm check`) need no build.
 */
export default function globalSetup(): void {
  if (!existsSync(`${PWA_DIST}/index.html`)) {
    throw new Error(`PWA build missing at ${PWA_DIST}: run pnpm --filter @agent-bridge/pwa build`);
  }
}
