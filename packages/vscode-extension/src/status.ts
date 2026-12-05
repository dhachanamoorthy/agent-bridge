import type { BridgeState } from './bridge.js';

export interface StatusModel {
  text: string;
  tooltip: string;
  command: string;
  /** Error look (`statusBarItem.errorBackground`). */
  error: boolean;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/** Status bar item for a bridge state. Clicking starts when stopped, shows pairing when running. */
export function statusModel(state: BridgeState): StatusModel {
  switch (state.status) {
    case 'stopped':
      return {
        text: '$(debug-disconnect) Agent Bridge',
        tooltip: 'Agent Bridge is stopped. Click to start.',
        command: 'agentBridge.start',
        error: false,
      };
    case 'starting':
      return {
        text: '$(loading~spin) Agent Bridge',
        tooltip: 'Agent Bridge is starting…',
        command: 'agentBridge.openLogs',
        error: false,
      };
    case 'running': {
      const agents = state.agents.map((a) => a.displayName).join(', ');
      return {
        text: `$(${state.tunnel ? 'globe' : 'broadcast'}) ${plural(state.devices.length, 'device')}`,
        tooltip: [
          `Agent Bridge is running at ${state.phoneUrl}`,
          `Agents: ${agents}`,
          state.localOnly ? 'Reachable from this computer only.' : '',
          state.tunnel ? 'Public through a tunnel: only paired devices get in.' : '',
          'Click to pair a device.',
        ]
          .filter(Boolean)
          .join('\n'),
        command: 'agentBridge.showPairing',
        error: false,
      };
    }
    case 'error':
      return {
        text: '$(error) Agent Bridge',
        tooltip: `Agent Bridge failed: ${state.message}\nClick to open the log.`,
        command: 'agentBridge.openLogs',
        error: true,
      };
  }
}
