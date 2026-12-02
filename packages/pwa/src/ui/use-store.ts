import { useEffect, useState } from 'preact/hooks';
import type { AppState } from '../state/reducer.js';
import type { Store } from '../state/store.js';

/** Re-render on every store change. */
export function useStoreState(store: Store): AppState {
  const [state, setState] = useState(store.getState());
  useEffect(() => {
    setState(store.getState());
    return store.subscribe(() => setState(store.getState()));
  }, [store]);
  return state;
}
