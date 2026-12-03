import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";

// Only off-screen, unsent edits compete for space. Saves have their own bounded retry window.
const MAX_INACTIVE = 32;
const INACTIVE_MS = 5 * 60_000;

class DraftStore {
  values = new Map<string, unknown>();
  changes = new EventTarget();
  private readers = new Map<string, number>();
  private inactive = new Map<string, number>();
  private timer?: ReturnType<typeof setTimeout>;
  open = true;

  close() {
    this.open = false;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.inactive.clear();
    this.values.clear();
  }

  remove(key: string) {
    this.inactive.delete(key);
    if (this.values.delete(key)) this.changes.dispatchEvent(new Event(key));
  }

  // Background tabs can wake after the deadline but before their timeout has run.
  read<T>(key: string, empty: T): T {
    if ((this.inactive.get(key) ?? Infinity) <= Date.now()) {
      this.inactive.delete(key);
      this.values.delete(key);
    }
    return this.values.has(key) ? (this.values.get(key) as T) : empty;
  }

  retain(key: string, saving: boolean) {
    this.inactive.delete(key);
    if (!this.open || saving || this.readers.has(key) || !this.values.has(key)) return;
    this.inactive.set(key, Date.now() + INACTIVE_MS);
    this.trim();
  }

  private trim() {
    for (const [key, deadline] of this.inactive) {
      if (this.inactive.size <= MAX_INACTIVE && deadline > Date.now()) {
        if (this.timer === undefined) {
          this.timer = setTimeout(() => {
            this.timer = undefined;
            this.trim();
          }, deadline - Date.now());
        }
        break;
      }
      this.inactive.delete(key);
      this.values.delete(key);
    }
  }

  subscribe(key: string, notify: () => void, saving: () => boolean) {
    this.readers.set(key, (this.readers.get(key) ?? 0) + 1);
    this.inactive.delete(key);
    this.changes.addEventListener(key, notify);
    return () => {
      this.changes.removeEventListener(key, notify);
      const others = this.readers.get(key)! - 1;
      if (others) this.readers.set(key, others);
      else {
        this.readers.delete(key);
        this.retain(key, saving());
      }
    };
  }
}

const DraftContext = createContext<DraftStore | null>(null);

export function FormDraftProvider({ children }: { children: ReactNode }) {
  const [store] = useState(() => new DraftStore());
  useLayoutEffect(() => {
    store.open = true;
    return () => store.close();
  }, [store]);
  return <DraftContext.Provider value={store}>{children}</DraftContext.Provider>;
}

export function useFormDraft<T>(
  key: string,
  initial: T | (() => T),
  keepWhileSaving?: (value: T) => boolean,
): [T, Dispatch<SetStateAction<T>>, () => void] {
  const store = useContext(DraftContext);
  if (!store) throw new Error("Form drafts need a workspace.");
  const initializer = useRef(initial);
  initializer.current = initial;
  const retention = useRef(keepWhileSaving);
  retention.current = keepWhileSaving;
  const slot = useMemo(() => {
    const seed = initializer.current;
    const empty = typeof seed === "function" ? (seed as () => T)() : seed;
    const read = () => store.read(key, empty);
    const subscribe = (notify: () => void) =>
      store.subscribe(key, notify, () => retention.current?.(read()) ?? false);
    return { empty, read, subscribe };
  }, [store, key]);
  const value = useSyncExternalStore(slot.subscribe, slot.read);
  const set = useCallback(
    (update: SetStateAction<T>) => {
      if (!store.open) return;
      const previous = slot.read();
      const next = typeof update === "function" ? (update as (prev: T) => T)(previous) : update;
      if (Object.is(next, previous)) return;
      if (Object.is(next, slot.empty)) {
        store.remove(key);
        return;
      }
      store.values.set(key, next);
      store.retain(key, retention.current?.(next) ?? false);
      store.changes.dispatchEvent(new Event(key));
    },
    [store, key, slot],
  );
  const reset = useCallback(() => store.remove(key), [store, key]);
  return [value, set, reset];
}
