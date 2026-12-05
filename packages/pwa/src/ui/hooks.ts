import { useEffect, useRef, useState } from 'preact/hooks';

/** A CSS media query the UI can follow; injected (browser `matchMedia`) so components stay testable. */
export interface MediaQuery {
  matches(): boolean;
  subscribe(listener: () => void): () => void;
}

export type MediaService = (query: string) => MediaQuery;

/** Wide enough for a persistent chat sidebar instead of a drawer. */
export const WIDE = '(min-width: 960px)';
/** Mouse/trackpad: Enter sends, shortcuts apply, hover affordances. */
export const FINE_POINTER = '(pointer: fine)';

export function useMedia(media: MediaService | undefined, query: string): boolean {
  const [matches, setMatches] = useState(() => media?.(query).matches() ?? false);
  useEffect(() => {
    if (!media) return;
    const mq = media(query);
    setMatches(mq.matches());
    return mq.subscribe(() => setMatches(mq.matches()));
  }, [media, query]);
  return matches;
}

/** The current time, refreshed every `everyMs` while `active` (for countdowns and "5m ago"). */
export function useNow(everyMs: number, active = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs, active]);
  return now;
}

/**
 * `value`, but updated at most once per `ms` (the last value always lands). `ms <= 0` passes through.
 * Used to re-parse long streaming markdown a few times a second instead of on every delta.
 */
export function useThrottled<T>(value: T, ms: number): T {
  const [shown, setShown] = useState(value);
  const last = useRef(0);
  useEffect(() => {
    if (ms <= 0) return;
    const wait = last.current + ms - Date.now();
    if (wait <= 0) {
      last.current = Date.now();
      setShown(value);
      return;
    }
    const timer = setTimeout(() => {
      last.current = Date.now();
      setShown(value);
    }, wait);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return ms <= 0 ? value : shown;
}
