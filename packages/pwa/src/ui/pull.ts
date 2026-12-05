import type { RefObject } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';

/** Pull distance (px, after resistance) that triggers on release. */
export const PULL_THRESHOLD = 64;
const MAX_PULL = 96;
const RESISTANCE = 0.5;

/**
 * Pull down at the top of a scroll container to act (here: reconnect now). Only while `enabled`.
 * Returns the current pull distance so the caller can draw an indicator.
 */
export function usePull(
  ref: RefObject<HTMLElement | null>,
  enabled: boolean,
  onPull: () => void,
): number {
  const [distance, setDistance] = useState(0);
  const action = useRef(onPull);
  action.current = onPull;

  useEffect(() => {
    const el = ref.current;
    if (!el || !enabled) {
      setDistance(0);
      return;
    }
    let startY: number | undefined;
    let pulled = 0;
    const onStart = (e: TouchEvent) => {
      const y = e.touches[0]?.clientY;
      startY = el.scrollTop <= 0 && y !== undefined ? y : undefined;
      pulled = 0;
    };
    const onMove = (e: TouchEvent) => {
      const y = e.touches[0]?.clientY;
      if (startY === undefined || y === undefined) return;
      pulled = Math.min(MAX_PULL, Math.max(0, (y - startY) * RESISTANCE));
      setDistance(pulled);
    };
    const onEnd = () => {
      if (startY !== undefined && pulled >= PULL_THRESHOLD) action.current();
      startY = undefined;
      pulled = 0;
      setDistance(0);
    };
    el.addEventListener('touchstart', onStart, { passive: true });
    el.addEventListener('touchmove', onMove, { passive: true });
    el.addEventListener('touchend', onEnd);
    el.addEventListener('touchcancel', onEnd);
    return () => {
      el.removeEventListener('touchstart', onStart);
      el.removeEventListener('touchmove', onMove);
      el.removeEventListener('touchend', onEnd);
      el.removeEventListener('touchcancel', onEnd);
    };
  }, [ref, enabled]);

  return distance;
}
