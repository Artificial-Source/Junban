import { useEffect, useRef, useCallback, useState } from "react";
import {
  isTaskMutationApplied,
  isTaskMutationOutcome,
  type TaskMutationOutcome,
} from "../task-mutations.js";
import { TaskMutationFeedback, taskMutationThrownMessage } from "./TaskMutationFeedback.js";

export interface ContextMenuItem {
  id: string;
  label: string;
  icon?: React.ReactNode;
  danger?: boolean;
  disabled?: boolean;
  separator?: boolean;
  shortcut?: string;
  submenu?: ContextMenuItem[];
  /** When true, clicking this submenu item won't close the menu. */
  keepOpen?: boolean;
  /** Suppress return-focus because the action opens a destination that takes focus ownership. */
  focusDestination?: boolean;
  onClick?: () =>
    | void
    | TaskMutationOutcome<unknown>
    | Promise<void | TaskMutationOutcome<unknown>>;
}

interface ContextMenuProps {
  items: ContextMenuItem[];
  position: { x: number; y: number };
  returnFocusTarget?: HTMLElement | null;
  onClose: () => void;
}

export function ContextMenu({ items, position, returnFocusTarget, onClose }: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [focusIndex, setFocusIndex] = useState(0);
  const [openSubmenu, setOpenSubmenu] = useState<string | null>(null);
  const [adjustedPosition, setAdjustedPosition] = useState(position);
  const [pendingItemId, setPendingItemId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const pendingRef = useRef(false);

  // Viewport clamping — adjust position if menu overflows
  useEffect(() => {
    if (!menuRef.current) return;
    const rect = menuRef.current.getBoundingClientRect();
    let { x, y } = position;
    if (y + rect.height > window.innerHeight) {
      y = Math.max(4, window.innerHeight - rect.height - 4);
    }
    if (x + rect.width > window.innerWidth) {
      x = Math.max(4, window.innerWidth - rect.width - 4);
    }
    if (x !== position.x || y !== position.y) {
      setAdjustedPosition({ x, y });
    }
  }, [position]);

  const requestClose = useCallback(
    (restoreFocus = true, completedAction = false) => {
      if (pendingRef.current && !completedAction) return;
      const menu = menuRef.current;
      const focusWasInsideMenu = menu?.contains(document.activeElement) ?? false;
      onClose();
      if (!restoreFocus || !focusWasInsideMenu || !returnFocusTarget) return;

      globalThis.setTimeout(() => {
        const activeElement = document.activeElement;
        const focusNeedsFallback =
          activeElement == null || activeElement === document.body || !activeElement.isConnected;
        if (focusNeedsFallback && returnFocusTarget.isConnected) {
          returnFocusTarget.focus({ preventScroll: true });
        }
      }, 0);
    },
    [onClose, returnFocusTarget],
  );

  const runItem = useCallback(
    (item: ContextMenuItem, focusTarget?: HTMLElement) => {
      if (!item.onClick || item.disabled || pendingRef.current) return;
      setActionError(null);

      const finish = (result: void | TaskMutationOutcome<unknown>) => {
        if (isTaskMutationOutcome(result) && !isTaskMutationApplied(result)) {
          setActionError(result.message);
          requestAnimationFrame(() => focusTarget?.focus({ preventScroll: true }));
          return;
        }
        if (!item.keepOpen) requestClose(!item.focusDestination, true);
      };
      const fail = (error: unknown) => {
        setActionError(taskMutationThrownMessage(error, "The action could not be completed."));
        requestAnimationFrame(() => focusTarget?.focus({ preventScroll: true }));
      };

      try {
        const result = item.onClick();
        if (!(result instanceof Promise)) {
          finish(result);
          return;
        }
        pendingRef.current = true;
        setPendingItemId(item.id);
        void result.then(finish, fail).finally(() => {
          pendingRef.current = false;
          setPendingItemId(null);
        });
      } catch (error) {
        fail(error);
      }
    },
    [requestClose],
  );

  // Close on outside click, Escape, scroll
  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        requestClose();
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        requestClose();
      }
    };
    const handleScroll = () => requestClose();

    document.addEventListener("mousedown", handleClick);
    document.addEventListener("keydown", handleKeyDown);
    document.addEventListener("scroll", handleScroll, true);
    return () => {
      document.removeEventListener("mousedown", handleClick);
      document.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("scroll", handleScroll, true);
    };
  }, [requestClose]);

  // Focus first item
  useEffect(() => {
    const buttons = menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]');
    buttons?.[0]?.focus();
  }, []);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      const enabledItems = items.filter((i) => !i.disabled);
      if (enabledItems.length === 0) return;

      switch (e.key) {
        case "ArrowDown": {
          e.preventDefault();
          const next = (focusIndex + 1) % enabledItems.length;
          setFocusIndex(next);
          const buttons = menuRef.current?.querySelectorAll<HTMLElement>(
            '[role="menuitem"]:not([aria-disabled="true"])',
          );
          buttons?.[next]?.focus();
          break;
        }
        case "ArrowUp": {
          e.preventDefault();
          const prev = (focusIndex - 1 + enabledItems.length) % enabledItems.length;
          setFocusIndex(prev);
          const buttons = menuRef.current?.querySelectorAll<HTMLElement>(
            '[role="menuitem"]:not([aria-disabled="true"])',
          );
          buttons?.[prev]?.focus();
          break;
        }
        case "ArrowRight": {
          const item = enabledItems[focusIndex];
          if (item?.submenu) {
            e.preventDefault();
            setOpenSubmenu(item.id);
          }
          break;
        }
        case "ArrowLeft": {
          if (openSubmenu) {
            e.preventDefault();
            setOpenSubmenu(null);
          }
          break;
        }
        case "Enter": {
          e.preventDefault();
          const item = enabledItems[focusIndex];
          if (item?.submenu) {
            setOpenSubmenu(item.id);
          } else if (item?.onClick) {
            const target = document.activeElement;
            void runItem(item, target instanceof HTMLElement ? target : undefined);
          }
          break;
        }
      }
    },
    [items, focusIndex, openSubmenu, runItem],
  );

  // Ensure menu stays in viewport
  const style: React.CSSProperties = {
    position: "fixed",
    left: adjustedPosition.x,
    top: adjustedPosition.y,
    zIndex: 100,
  };

  return (
    <div
      ref={menuRef}
      role="menu"
      className="min-w-[180px] py-1 bg-surface border border-border rounded-lg shadow-xl animate-scale-fade-in"
      style={style}
      onKeyDown={handleKeyDown}
      aria-busy={pendingItemId !== null || undefined}
    >
      {items.map((item) => (
        <div key={item.id} className="relative">
          <button
            role="menuitem"
            aria-disabled={item.disabled || pendingItemId !== null}
            disabled={pendingItemId !== null}
            tabIndex={-1}
            onClick={(event) => {
              if (item.disabled) return;
              if (item.submenu) {
                setOpenSubmenu(openSubmenu === item.id ? null : item.id);
                return;
              }
              void runItem(item, event.currentTarget);
            }}
            onMouseEnter={() => {
              if (item.submenu) setOpenSubmenu(item.id);
              else setOpenSubmenu(null);
            }}
            className={`w-full flex items-center gap-2.5 px-3 py-1.5 text-sm text-left transition-colors ${
              item.disabled
                ? "text-on-surface-muted cursor-not-allowed"
                : item.danger
                  ? "text-error hover:bg-error/10"
                  : "text-on-surface hover:bg-surface-tertiary"
            }`}
          >
            {item.icon && <span className="w-4 flex-shrink-0">{item.icon}</span>}
            <span className="flex-1">{item.label}</span>
            {item.shortcut && (
              <span className="text-on-surface-muted text-xs ml-4 flex-shrink-0">
                {item.shortcut}
              </span>
            )}
            {item.submenu && <span className="text-on-surface-muted text-xs">&#9656;</span>}
          </button>
          {item.submenu && openSubmenu === item.id && (
            <div className="absolute left-full top-0 ml-0.5 min-w-[160px] py-1 bg-surface border border-border rounded-lg shadow-xl">
              {item.submenu.map((sub) => (
                <div key={sub.id}>
                  <button
                    role="menuitem"
                    aria-disabled={sub.disabled || pendingItemId !== null}
                    disabled={pendingItemId !== null}
                    tabIndex={-1}
                    onClick={(event) => {
                      if (sub.disabled) return;
                      void runItem(sub, event.currentTarget);
                    }}
                    className={`w-full flex items-center gap-2.5 px-3 py-1.5 text-sm text-left transition-colors ${
                      sub.disabled
                        ? "text-on-surface-muted cursor-not-allowed"
                        : sub.danger
                          ? "text-error hover:bg-error/10"
                          : "text-on-surface hover:bg-surface-tertiary"
                    }`}
                  >
                    {sub.icon && <span className="w-4 flex-shrink-0">{sub.icon}</span>}
                    <span className="flex-1">{sub.label}</span>
                    {sub.shortcut && (
                      <span className="text-on-surface-muted text-xs ml-4 flex-shrink-0">
                        {sub.shortcut}
                      </span>
                    )}
                  </button>
                  {sub.separator && (
                    <div className="my-1 border-t border-border/50" role="separator" />
                  )}
                </div>
              ))}
            </div>
          )}
          {item.separator && <div className="my-1 border-t border-border/50" role="separator" />}
        </div>
      ))}
      <TaskMutationFeedback message={actionError} className="px-3 py-2 text-xs text-error" />
    </div>
  );
}
