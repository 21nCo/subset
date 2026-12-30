/** Holds the view state an MCP App bridge publishes to its subscribers. */
export function createBridgeState<State extends object>(initial: State) {
  let current = initial;
  const listeners = new Set<(state: State) => void>();

  return {
    get current() {
      return current;
    },
    update(change: Partial<State>) {
      current = { ...current, ...change };
      for (const listener of listeners) listener(current);
    },
    subscribe(listener: (state: State) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }
  };
}
