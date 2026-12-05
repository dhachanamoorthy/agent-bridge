import { useRef, useState } from 'preact/hooks';
import { act } from 'preact/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { byText, click, mount, unmount } from '../testing/dom.js';
import { ConnectionBanner, ConnectionPill } from './connection.js';
import { type MediaQuery, useMedia, useThrottled } from './hooks.js';
import { PULL_THRESHOLD, usePull } from './pull.js';
import { Settings } from './settings.js';
import { AUTO_DISMISS_MS, Toast } from './toast.js';

const mounted: HTMLElement[] = [];
async function show(vnode: preact.ComponentChild) {
  const el = await mount(vnode);
  mounted.push(el);
  return el;
}
afterEach(async () => {
  for (const el of mounted.splice(0)) await unmount(el);
  vi.useRealTimers();
});

describe('Toast', () => {
  it('auto-dismisses info and warnings but keeps errors until dismissed', async () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    const warn = await show(
      <Toast notice={{ id: 1, text: 'Retrying', level: 'warn' }} onDismiss={onDismiss} />,
    );
    expect(warn.querySelector('.notice-warn[role="status"]')?.textContent).toContain('Retrying');
    await act(() => {
      vi.advanceTimersByTime(AUTO_DISMISS_MS);
    });
    expect(onDismiss).toHaveBeenCalledTimes(1);

    const error = await show(
      <Toast notice={{ id: 2, text: 'Broke', level: 'error' }} onDismiss={onDismiss} />,
    );
    expect(error.querySelector('.notice-error[role="alert"]')).not.toBeNull();
    await act(() => {
      vi.advanceTimersByTime(AUTO_DISMISS_MS * 2);
    });
    expect(onDismiss).toHaveBeenCalledTimes(1);
    await click(byText(error, 'button', 'Dismiss'));
    expect(onDismiss).toHaveBeenCalledTimes(2);

    const none = await show(<Toast notice={undefined} onDismiss={onDismiss} />);
    expect(none.innerHTML).toBe('');
  });
});

describe('Connection', () => {
  it('pill keeps a plain label; banner counts down to the next attempt', async () => {
    vi.useFakeTimers();
    const pill = await show(<ConnectionPill connection={{ phase: 'open' }} />);
    expect(pill.querySelector('output.conn-open')?.textContent).toBe('Connected');

    const onRetry = vi.fn();
    const banner = await show(
      <ConnectionBanner
        connection={{ phase: 'waiting', attempt: 2, retryInMs: 4000 }}
        onRetry={onRetry}
      />,
    );
    expect(banner.textContent).toContain('Retrying in 4s');
    await act(() => {
      vi.advanceTimersByTime(2100);
    });
    expect(banner.textContent).toContain('Retrying in 2s');
    await act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(banner.textContent).toContain('Retrying…');
    await click(byText(banner, 'button', 'Retry'));
    expect(onRetry).toHaveBeenCalled();
  });

  it('banner: reconnecting, failed, and hidden when fine', async () => {
    const again = await show(
      <ConnectionBanner connection={{ phase: 'connecting', attempt: 1 }} onRetry={vi.fn()} />,
    );
    expect(again.textContent).toContain('Reconnecting');
    expect(again.querySelector('button')).toBeNull();
    const failed = await show(
      <ConnectionBanner
        connection={{ phase: 'failed', reason: 'incompatible', message: 'v9' }}
        onRetry={vi.fn()}
      />,
    );
    expect(failed.textContent).toContain('v9');
    for (const connection of [
      { phase: 'open' } as const,
      { phase: 'connecting', attempt: 0 } as const,
      { phase: 'stopped' } as const,
    ]) {
      const el = await show(<ConnectionBanner connection={connection} onRetry={vi.fn()} />);
      expect(el.innerHTML).toBe('');
    }
  });
});

describe('Settings', () => {
  it('shows connection details and shortcuts; unpairing needs a second tap', async () => {
    const onUnpair = vi.fn();
    const el = await show(
      <Settings
        connection={{ phase: 'open' }}
        origin="mac.local:7420"
        deviceId="dev-1"
        userAgent="Macintosh"
        showShortcuts
        onUnpair={onUnpair}
        onDone={vi.fn()}
      />,
    );
    expect(el.textContent).toContain('mac.local:7420');
    expect(el.textContent).toContain('dev-1');
    expect(el.querySelector('kbd')?.textContent).toBe('⌘');
    await click(byText(el, 'button', 'Unpair this device'));
    expect(onUnpair).not.toHaveBeenCalled();
    await click(byText(el, 'button', 'Keep paired'));
    await click(byText(el, 'button', 'Unpair this device'));
    await click(byText(el, 'button', 'Unpair now'));
    expect(onUnpair).toHaveBeenCalledTimes(1);

    const plain = await show(
      <Settings
        connection={{ phase: 'waiting', attempt: 1, retryInMs: 1 }}
        showShortcuts={false}
        onDone={vi.fn()}
      />,
    );
    expect(plain.querySelector('kbd')).toBeNull();
    expect(plain.textContent).not.toContain('Unpair');
    expect(plain.textContent).toContain('Reconnecting…');
  });
});

describe('hooks', () => {
  it('useMedia follows a media query and unsubscribes', async () => {
    let matches = false;
    const listeners = new Set<() => void>();
    const media = (): MediaQuery => ({
      matches: () => matches,
      subscribe: (l) => {
        listeners.add(l);
        return () => listeners.delete(l);
      },
    });
    function Probe() {
      return <p>{useMedia(media, '(x)') ? 'yes' : 'no'}</p>;
    }
    const el = await show(<Probe />);
    expect(el.textContent).toBe('no');
    matches = true;
    await act(() => {
      for (const l of listeners) l();
    });
    expect(el.textContent).toBe('yes');
    const none = await show(<NoMedia />);
    expect(none.textContent).toBe('no');
    function NoMedia() {
      return <p>{useMedia(undefined, '(x)') ? 'yes' : 'no'}</p>;
    }
  });

  it('useThrottled passes through at 0ms and otherwise lands the last value per interval', async () => {
    vi.useFakeTimers();
    let set: (v: string) => void = () => {};
    function Live({ ms }: { ms: number }) {
      const [v, setV] = useState('a');
      set = setV;
      return <p>{useThrottled(v, ms)}</p>;
    }
    const el = await show(<Live ms={100} />);
    expect(el.textContent).toBe('a');
    await act(() => set('b'));
    await act(() => set('c'));
    expect(el.textContent).toBe('a');
    await act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(el.textContent).toBe('c');
    const direct = await show(<Live ms={0} />);
    await act(() => set('z'));
    expect(direct.textContent).toBe('z');
  });
});

describe('usePull', () => {
  it('fires after pulling past the threshold from the top, only while enabled', async () => {
    const onPull = vi.fn();
    let distance = 0;
    function Probe({ enabled }: { enabled: boolean }) {
      const ref = useRef<HTMLDivElement>(null);
      distance = usePull(ref, enabled, onPull);
      return <div ref={ref} class="scroller" />;
    }
    const el = await show(<Probe enabled />);
    const box = el.querySelector('.scroller') as HTMLElement;
    const touch = (type: string, y?: number) =>
      act(() => {
        const e = new Event(type) as Event & { touches: { clientY: number }[] };
        Object.defineProperty(e, 'touches', { value: y === undefined ? [] : [{ clientY: y }] });
        box.dispatchEvent(e);
      });
    await touch('touchstart', 0);
    await touch('touchmove', 60);
    expect(distance).toBe(30);
    await touch('touchend');
    expect(onPull).not.toHaveBeenCalled();
    await touch('touchstart', 0);
    await touch('touchmove', PULL_THRESHOLD * 2 + 10);
    await touch('touchend');
    expect(onPull).toHaveBeenCalledTimes(1);
    expect(distance).toBe(0);
    // Scrolled down: no pull.
    box.scrollTop = 50;
    Object.defineProperty(box, 'scrollTop', { configurable: true, value: 50 });
    await touch('touchstart', 0);
    await touch('touchmove', 300);
    await touch('touchcancel');
    expect(onPull).toHaveBeenCalledTimes(1);
  });
});
