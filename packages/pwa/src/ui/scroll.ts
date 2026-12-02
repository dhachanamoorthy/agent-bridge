import type { RefObject } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';

/** Distance from the bottom (px) still counted as "at the bottom". */
const SLACK_PX = 48;

/**
 * Keep a scroll container pinned to the bottom while content streams in, but stop following as soon
 * as the user scrolls up; `jump()` re-pins. `stuck` drives a "jump to latest" button.
 */
export function useAutoScroll(ref: RefObject<HTMLElement | null>, content: unknown) {
  const [stuck, setStuck] = useState(true);
  const pinned = useRef(true);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onScroll = () => {
      const near = el.scrollHeight - el.scrollTop - el.clientHeight <= SLACK_PX;
      pinned.current = near;
      setStuck(near);
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, [ref]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [content, ref]);

  const jump = () => {
    const el = ref.current;
    if (el) el.scrollTop = el.scrollHeight;
    pinned.current = true;
    setStuck(true);
  };

  return { stuck, jump };
}
