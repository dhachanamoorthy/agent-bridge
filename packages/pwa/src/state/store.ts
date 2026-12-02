import { type Action, type AppState, initialState, reducer } from './reducer.js';

export interface Store {
  getState(): AppState;
  dispatch(action: Action): void;
  /** Called after every state change. Returns an unsubscribe function. */
  subscribe(listener: () => void): () => void;
}

export function createStore(initial: AppState = initialState): Store {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    getState: () => state,
    dispatch(action) {
      const next = reducer(state, action);
      if (next === state) return;
      state = next;
      for (const l of [...listeners]) l();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
