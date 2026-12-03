import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";

// Drafts belong to this workspace visit, not the route or persistent browser storage.
const DraftContext = createContext<{ values: Map<string, unknown>; changes: EventTarget } | null>(
  null,
);

export function FormDraftProvider({ children }: { children: ReactNode }) {
  const [store] = useState(() => ({
    values: new Map<string, unknown>(),
    changes: new EventTarget(),
  }));
  return <DraftContext.Provider value={store}>{children}</DraftContext.Provider>;
}

export function useFormDraft<T>(
  key: string,
  initial: T | (() => T),
): [T, Dispatch<SetStateAction<T>>, () => void] {
  const store = useContext(DraftContext);
  if (!store) throw new Error("Form drafts need a workspace.");
  const initializer = useRef(initial);
  initializer.current = initial;
  const slot = useMemo(() => {
    const seed = initializer.current;
    const empty = typeof seed === "function" ? (seed as () => T)() : seed;
    const read = () => (store.values.has(key) ? (store.values.get(key) as T) : empty);
    const subscribe = (notify: () => void) => {
      store.changes.addEventListener(key, notify);
      return () => store.changes.removeEventListener(key, notify);
    };
    return { read, subscribe };
  }, [store, key]);
  const value = useSyncExternalStore(slot.subscribe, slot.read);
  const set = useCallback(
    (update: SetStateAction<T>) => {
      const previous = slot.read();
      const next = typeof update === "function" ? (update as (prev: T) => T)(previous) : update;
      if (Object.is(next, previous)) return;
      store.values.set(key, next);
      store.changes.dispatchEvent(new Event(key));
    },
    [store, key, slot],
  );
  const reset = useCallback(() => {
    if (store.values.delete(key)) store.changes.dispatchEvent(new Event(key));
  }, [store, key]);
  return [value, set, reset];
}
