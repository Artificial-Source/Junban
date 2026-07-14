import { useState, useEffect, useCallback, useRef } from "react";
import { motion } from "framer-motion";
import { Search } from "lucide-react";
import { AnimatedPresence } from "./AnimatedPresence.js";
import { useReducedMotion } from "./useReducedMotion.js";
import { scaleIn, backdrop } from "../utils/animation-variants.js";
import { useFocusTrap } from "../hooks/useFocusTrap.js";
import { t } from "../i18n/index.js";

interface Command {
  id: string;
  name: string;
  callback: () => void | Promise<void>;
  hotkey?: string;
}

interface CommandPaletteProps {
  commands: Command[];
  isOpen: boolean;
  onClose: () => void;
}

export function CommandPalette({ commands, isOpen, onClose }: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [executingCommandId, setExecutingCommandId] = useState<string | null>(null);
  const [executionError, setExecutionError] = useState<string | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef, isOpen);

  useEffect(() => {
    if (isOpen) {
      setQuery("");
      setSelectedIndex(0);
      setExecutingCommandId(null);
      setExecutionError(null);
    }
  }, [isOpen]);

  const filtered = commands.filter((cmd) => cmd.name.toLowerCase().includes(query.toLowerCase()));

  // Reset selection when query changes
  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  useEffect(() => {
    if (!isOpen) return;
    const selected = filtered[selectedIndex];
    if (!selected) return;

    const element = listRef.current?.querySelector<HTMLLIElement>(`#cmd-${selected.id}`);
    element?.scrollIntoView({ block: "nearest" });
  }, [isOpen, filtered, selectedIndex]);

  const handleSelect = useCallback(
    async (command: Command) => {
      if (executingCommandId) return;
      setExecutingCommandId(command.id);
      setExecutionError(null);
      try {
        await command.callback();
        onClose();
      } catch {
        setExecutionError(`Could not run “${command.name}”. Check the command and try again.`);
      } finally {
        setExecutingCommandId(null);
      }
    },
    [executingCommandId, onClose],
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      switch (e.key) {
        case "ArrowDown":
          e.preventDefault();
          setSelectedIndex((i) => Math.min(i + 1, filtered.length - 1));
          break;
        case "ArrowUp":
          e.preventDefault();
          setSelectedIndex((i) => Math.max(i - 1, 0));
          break;
        case "Enter":
          e.preventDefault();
          if (filtered[selectedIndex]) {
            void handleSelect(filtered[selectedIndex]);
          }
          break;
        case "Escape":
          e.preventDefault();
          onClose();
          break;
      }
    },
    [filtered, selectedIndex, handleSelect, onClose],
  );

  const reducedMotion = useReducedMotion();

  return (
    <AnimatedPresence>
      {isOpen && (
        <motion.div
          className="fixed inset-0 z-50 flex items-start justify-center pt-8 md:pt-24 bg-black/50"
          role="dialog"
          aria-modal="true"
          aria-label="Command palette"
          onClick={onClose}
          variants={reducedMotion ? undefined : backdrop}
          initial={reducedMotion ? undefined : "initial"}
          animate="animate"
          exit="exit"
        >
          <motion.div
            ref={dialogRef}
            className="w-full max-w-lg mx-3 md:mx-0 bg-surface rounded-lg shadow-2xl overflow-hidden border border-border"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={handleKeyDown}
            variants={reducedMotion ? undefined : scaleIn}
            initial={reducedMotion ? undefined : "initial"}
            animate="animate"
            exit="exit"
          >
            <div className="flex items-center gap-3 px-4 border-b border-border">
              <Search size={16} className="text-on-surface-muted flex-shrink-0" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t("command.placeholder")}
                className="w-full py-3 bg-transparent text-on-surface placeholder-on-surface-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-surface rounded-sm"
                data-autofocus
                role="combobox"
                aria-expanded={filtered.length > 0}
                aria-controls="command-palette-list"
                aria-activedescendant={
                  filtered[selectedIndex] ? `cmd-${filtered[selectedIndex].id}` : undefined
                }
              />
            </div>
            <ul
              ref={listRef}
              id="command-palette-list"
              role="listbox"
              aria-label="Commands"
              className="max-h-64 overflow-auto py-1"
            >
              {filtered.map((cmd, index) => (
                <li
                  key={cmd.id}
                  id={`cmd-${cmd.id}`}
                  role="option"
                  aria-selected={index === selectedIndex}
                >
                  <button
                    onClick={() => void handleSelect(cmd)}
                    disabled={executingCommandId !== null}
                    aria-busy={executingCommandId === cmd.id}
                    tabIndex={-1}
                    className={`w-full text-left px-4 py-2 flex justify-between text-sm transition-colors disabled:opacity-60 ${
                      index === selectedIndex
                        ? "bg-accent-action/10 text-accent-foreground"
                        : "text-on-surface hover:bg-surface-secondary"
                    }`}
                  >
                    <span>{cmd.name}</span>
                    {cmd.hotkey && (
                      <kbd className="text-xs text-on-surface-muted bg-surface-tertiary px-1.5 py-0.5 rounded">
                        {cmd.hotkey}
                      </kbd>
                    )}
                  </button>
                </li>
              ))}
              {filtered.length === 0 && (
                <li className="px-4 py-2 text-sm text-on-surface-muted">
                  {t("command.noMatches")}
                </li>
              )}
            </ul>
            {executionError && (
              <p
                role="alert"
                aria-live="assertive"
                className="border-t border-error/20 bg-error/10 px-4 py-2 text-sm text-error"
              >
                {executionError}
              </p>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatedPresence>
  );
}
