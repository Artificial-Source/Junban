export interface UndoableAction {
  description: string;
  execute(): Promise<void>;
  undo(): Promise<void>;
  /** Release receipts or other retained state once no history entry owns this action. */
  discard?(): void;
}

const MAX_STACK_DEPTH = 50;

export interface UndoStackEntry {
  readonly token: number;
  readonly action: UndoableAction;
}

/**
 * Undo/redo manager using the command pattern.
 * Each mutation is wrapped as an UndoableAction and receives a unique stack token.
 */
export class UndoManager {
  private undoStack: UndoStackEntry[] = [];
  private redoStack: UndoStackEntry[] = [];
  private subscribers = new Set<() => void>();
  private operationQueue: Promise<void> = Promise.resolve();
  private activePerforms = new Map<UndoableAction, Promise<void>>();
  private nextToken = 0;

  private runExclusive<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.operationQueue.then(operation, operation);
    this.operationQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** Execute an action and push it to the undo stack. Concurrent calls join by action identity. */
  perform(action: UndoableAction): Promise<void> {
    const active = this.activePerforms.get(action);
    if (active) return active;

    const operation = this.runExclusive(async () => {
      await action.execute();
      this.undoStack.push({ token: ++this.nextToken, action });
      const discarded: UndoStackEntry[] = this.redoStack;
      if (this.undoStack.length > MAX_STACK_DEPTH) {
        const evicted = this.undoStack.shift();
        if (evicted) discarded.push(evicted);
      }
      this.redoStack = [];
      this.discardUnretained(discarded);
      this.notify();
    });
    this.activePerforms.set(action, operation);
    void operation.then(
      () => {
        if (this.activePerforms.get(action) === operation) this.activePerforms.delete(action);
      },
      () => {
        if (this.activePerforms.get(action) === operation) this.activePerforms.delete(action);
      },
    );
    return operation;
  }

  /** Undo the most recent action and return its stable stack identity. */
  async undoWithToken(): Promise<UndoStackEntry | null> {
    return this.runExclusive(async () => {
      const entry = this.undoStack.at(-1);
      if (!entry) return null;
      // Keep the exact source entry and stack flags intact until the operation succeeds.
      await entry.action.undo();
      this.undoStack.pop();
      this.redoStack.push(entry);
      this.notify();
      return entry;
    });
  }

  /** Undo the most recent action. */
  async undo(): Promise<UndoableAction | null> {
    const entry = await this.undoWithToken();
    return entry?.action ?? null;
  }

  /**
   * Undo one exact retained action without disturbing unrelated newer entries.
   * The action moves to redo only after its undo succeeds.
   */
  async undoAction(action: UndoableAction): Promise<UndoStackEntry | null> {
    return this.runExclusive(async () => {
      const index = this.undoStack.findLastIndex((entry) => entry.action === action);
      if (index < 0) return null;
      const entry = this.undoStack[index]!;
      await entry.action.undo();
      this.undoStack.splice(index, 1);
      this.redoStack.push(entry);
      this.notify();
      return entry;
    });
  }

  /** Return the exact entry currently eligible for redo. */
  peekRedo(): UndoStackEntry | null {
    return this.redoStack.at(-1) ?? null;
  }

  /** Redo only when the expected token is still at the top of the redo stack. */
  async redoWithToken(expectedToken?: number): Promise<UndoStackEntry | null> {
    return this.runExclusive(async () => {
      const entry = this.redoStack.at(-1);
      if (!entry || (expectedToken !== undefined && entry.token !== expectedToken)) return null;
      // A failed redo remains the exact redo candidate; do not publish false stack success.
      await entry.action.execute();
      this.redoStack.pop();
      this.undoStack.push(entry);
      this.notify();
      return entry;
    });
  }

  /** Redo the most recently undone action. */
  async redo(): Promise<UndoableAction | null> {
    const entry = await this.redoWithToken();
    return entry?.action ?? null;
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  subscribe(listener: () => void): () => void {
    this.subscribers.add(listener);
    return () => this.subscribers.delete(listener);
  }

  private discardUnretained(entries: UndoStackEntry[]): void {
    if (entries.length === 0) return;
    const retained = new Set([...this.undoStack, ...this.redoStack].map((entry) => entry.action));
    for (const action of new Set(entries.map((entry) => entry.action))) {
      if (!retained.has(action)) action.discard?.();
    }
  }

  private notify(): void {
    for (const listener of [...this.subscribers]) {
      listener();
    }
  }
}
