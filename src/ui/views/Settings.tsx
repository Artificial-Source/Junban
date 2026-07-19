import { lazy, Suspense, useState, useEffect, useCallback, useRef } from "react";
import {
  X,
  SlidersHorizontal,
  Palette,
  Bot,
  Mic,
  Puzzle,
  Keyboard,
  Database,
  Info,
  FileText,
  ArrowLeft,
  ChevronRight,
  Sparkles,
} from "lucide-react";
import { useIsMobile } from "../hooks/useIsMobile.js";
import { useFocusTrap } from "../hooks/useFocusTrap.js";
import { ErrorBoundary } from "../components/ErrorBoundary.js";
import type { SettingsInitialFocus, SettingsTab } from "./settings/types.js";
import { endNamedPerfSpan, markPerf } from "../../utils/perf.js";

const GeneralTab = lazy(() =>
  import("./settings/GeneralTab.js").then((module) => ({ default: module.GeneralTab })),
);
const AppearanceTab = lazy(() =>
  import("./settings/AppearanceTab.js").then((module) => ({ default: module.AppearanceTab })),
);
const FeaturesTab = lazy(() =>
  import("./settings/FeaturesTab.js").then((module) => ({ default: module.FeaturesTab })),
);
const AITab = lazy(() =>
  import("./settings/AITab.js").then((module) => ({ default: module.AITab })),
);
const VoiceTab = lazy(() =>
  import("./settings/VoiceTab.js").then((module) => ({ default: module.VoiceTab })),
);
const PluginsTab = lazy(() =>
  import("./settings/PluginsTab.js").then((module) => ({ default: module.PluginsTab })),
);
const TemplatesTab = lazy(() =>
  import("./settings/TemplatesTab.js").then((module) => ({ default: module.TemplatesTab })),
);
const KeyboardTab = lazy(() =>
  import("./settings/KeyboardTab.js").then((module) => ({ default: module.KeyboardTab })),
);
const DataTab = lazy(() =>
  import("./settings/DataTab.js").then((module) => ({ default: module.DataTab })),
);
const AboutTab = lazy(() =>
  import("./settings/AboutTab.js").then((module) => ({ default: module.AboutTab })),
);

export type { SettingsInitialFocus, SettingsTab };

interface SettingsProps {
  activeTab?: SettingsTab;
  initialFocus?: SettingsInitialFocus;
  onClose: () => void;
  returnFocusTarget?: HTMLElement | null;
}

interface TabMeta {
  id: SettingsTab;
  label: string;
  subtitle?: string;
  icon: React.ReactNode;
  mobileIcon: React.ReactNode;
}

const TABS: TabMeta[] = [
  {
    id: "general",
    label: "Essentials",
    subtitle: "Everyday task basics",
    icon: <SlidersHorizontal className="w-4 h-4" />,
    mobileIcon: <SlidersHorizontal className="w-5 h-5" />,
  },
  {
    id: "appearance",
    label: "Appearance",
    subtitle: "Theme & layout",
    icon: <Palette className="w-4 h-4" />,
    mobileIcon: <Palette className="w-5 h-5" />,
  },
  {
    id: "features",
    label: "Advanced",
    subtitle: "Optional upgrades",
    icon: <Sparkles className="w-4 h-4" />,
    mobileIcon: <Sparkles className="w-5 h-5" />,
  },
  {
    id: "keyboard",
    label: "Keyboard",
    subtitle: "Shortcuts",
    icon: <Keyboard className="w-4 h-4" />,
    mobileIcon: <Keyboard className="w-5 h-5" />,
  },
  {
    id: "templates",
    label: "Templates",
    subtitle: "Repeatable tasks",
    icon: <FileText className="w-4 h-4" />,
    mobileIcon: <FileText className="w-5 h-5" />,
  },
  {
    id: "ai",
    label: "AI",
    subtitle: "Chat, models & providers",
    icon: <Bot className="w-4 h-4" />,
    mobileIcon: <Bot className="w-5 h-5" />,
  },
  {
    id: "voice",
    label: "Voice",
    subtitle: "Speech & dictation",
    icon: <Mic className="w-4 h-4" />,
    mobileIcon: <Mic className="w-5 h-5" />,
  },
  {
    id: "plugins",
    label: "Extensions",
    subtitle: "Built-ins & community",
    icon: <Puzzle className="w-4 h-4" />,
    mobileIcon: <Puzzle className="w-5 h-5" />,
  },
  {
    id: "data",
    label: "Data",
    subtitle: "Backup & transfer",
    icon: <Database className="w-4 h-4" />,
    mobileIcon: <Database className="w-5 h-5" />,
  },
  {
    id: "about",
    label: "About",
    subtitle: "Version & system info",
    icon: <Info className="w-4 h-4" />,
    mobileIcon: <Info className="w-5 h-5" />,
  },
];

// Sections for the mobile index page
const MOBILE_SECTIONS: { label: string; tabs: SettingsTab[] }[] = [
  { label: "Essentials", tabs: ["general", "appearance"] },
  { label: "Advanced", tabs: ["features", "keyboard", "templates"] },
  { label: "AI & Voice", tabs: ["ai", "voice"] },
  { label: "Extensions", tabs: ["plugins"] },
  { label: "Data", tabs: ["data"] },
  { label: "Info", tabs: ["about"] },
];

function renderTabContent(
  tab: SettingsTab,
  initialFocus: SettingsInitialFocus | undefined,
  onInitialFocusApplied: () => void,
) {
  const fallback = (
    <div className="flex min-h-[240px] items-center justify-center text-sm text-on-surface-muted">
      Loading settings...
    </div>
  );
  const errorFallback = (
    <div className="flex min-h-[240px] items-center justify-center text-sm text-error">
      Failed to load this settings tab. Refresh and try again.
    </div>
  );
  const wrap = (content: React.ReactNode) => (
    <ErrorBoundary fallback={errorFallback}>
      <Suspense fallback={fallback}>{content}</Suspense>
    </ErrorBoundary>
  );

  switch (tab) {
    case "general":
      return wrap(<GeneralTab />);
    case "appearance":
      return wrap(<AppearanceTab />);
    case "features":
      return wrap(<FeaturesTab />);
    case "ai":
      return wrap(<AITab />);
    case "voice":
      return wrap(<VoiceTab />);
    case "plugins":
      return wrap(<PluginsTab />);
    case "templates":
      return wrap(<TemplatesTab />);
    case "keyboard":
      return wrap(<KeyboardTab />);
    case "data":
      return wrap(
        <DataTab initialFocus={initialFocus} onInitialFocusApplied={onInitialFocusApplied} />,
      );
    case "about":
      return wrap(<AboutTab />);
  }
}

export function Settings({
  activeTab: initialTab,
  initialFocus,
  onClose,
  returnFocusTarget,
}: SettingsProps) {
  const isMobile = useIsMobile();
  const backdropRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const mobileBackButtonRef = useRef<HTMLButtonElement>(null);
  const mobileOriginTabRef = useRef<SettingsTab | null>(null);
  // Settings manages its own tab state. The initialTab prop is used only on mount
  // (or when changed from outside, e.g. command palette "Open AI settings").
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab ?? "general");
  const [pendingInitialFocus, setPendingInitialFocus] = useState<SettingsInitialFocus | undefined>(
    initialFocus,
  );
  const handleInitialFocusApplied = useCallback(() => setPendingInitialFocus(undefined), []);
  // null = show the mobile index page; a tab id = show that tab's content
  const [mobileSelectedTab, setMobileSelectedTab] = useState<SettingsTab | null>(
    isMobile && initialTab && initialTab !== "general" ? initialTab : null,
  );
  const [mobileAnnouncement, setMobileAnnouncement] = useState(() => {
    const initialMobileTab =
      isMobile && initialTab && initialTab !== "general"
        ? TABS.find((tab) => tab.id === initialTab)
        : null;
    return initialMobileTab ? `${initialMobileTab.label} settings opened` : "";
  });

  // Sync if the caller changes initialTab after mount (e.g. re-opening at a different tab)
  const [prevInitialTab, setPrevInitialTab] = useState(initialTab);
  if (initialTab !== prevInitialTab) {
    setPrevInitialTab(initialTab);
    if (initialTab) {
      setActiveTab(initialTab);
      if (isMobile) {
        const mobileTab = initialTab === "general" ? null : initialTab;
        setMobileSelectedTab(mobileTab);
        setMobileAnnouncement(
          mobileTab
            ? `${TABS.find((tab) => tab.id === mobileTab)?.label ?? "Settings"} settings opened`
            : "Settings categories opened",
        );
      }
    }
  }

  const handleTabChange = (tab: SettingsTab) => {
    setActiveTab(tab);
  };

  const handleMobileTabChange = (tab: TabMeta) => {
    mobileOriginTabRef.current = tab.id;
    setActiveTab(tab.id);
    setMobileAnnouncement(`${tab.label} settings opened`);
    setMobileSelectedTab(tab.id);
  };

  const handleMobileBack = () => {
    setMobileAnnouncement("Settings categories opened");
    setMobileSelectedTab(null);
  };

  useEffect(() => {
    if (!isMobile) return;
    if (mobileSelectedTab !== null) {
      mobileBackButtonRef.current?.focus({ preventScroll: true });
      return;
    }

    const originTab = mobileOriginTabRef.current;
    if (!originTab) return;
    dialogRef.current
      ?.querySelector<HTMLButtonElement>(`[data-settings-mobile-tab="${originTab}"]`)
      ?.focus({ preventScroll: true });
    mobileOriginTabRef.current = null;
  }, [isMobile, mobileSelectedTab]);

  useEffect(() => {
    markPerf("junban:settings-visible");
    endNamedPerfSpan("junban:settings-open", { tab: activeTab });
  }, [activeTab]);

  useEffect(() => {
    const backdrop = backdropRef.current;
    const parent = backdrop?.parentElement;
    if (!backdrop || !parent) return;

    const previousBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const backgroundElements = Array.from(parent.children).filter(
      (element): element is HTMLElement => element instanceof HTMLElement && element !== backdrop,
    );
    const previousState = backgroundElements.map((element) => {
      const ariaHidden = element.getAttribute("aria-hidden");
      return {
        element,
        inert: element.inert,
        ariaHidden,
        changedAriaHidden: ariaHidden !== "true",
      };
    });

    for (const { element, changedAriaHidden } of previousState) {
      element.inert = true;
      if (changedAriaHidden) element.setAttribute("aria-hidden", "true");
    }

    return () => {
      document.body.style.overflow = previousBodyOverflow;
      for (const { element, inert, ariaHidden, changedAriaHidden } of previousState) {
        element.inert = inert;
        if (!changedAriaHidden) continue;
        if (ariaHidden === null) element.removeAttribute("aria-hidden");
        else element.setAttribute("aria-hidden", ariaHidden);
      }
    };
  }, []);

  // Declare the trap after background isolation so cleanup makes the opener
  // available before attempting exact focus restoration.
  useFocusTrap(dialogRef, true, returnFocusTarget);

  const handleKeyDown = useCallback(
    (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;

      // Nested plugin dialogs own Escape while present. Settings remains the
      // single owner only when no child modal is active.
      const nestedDialog = dialogRef.current?.querySelector('[role="dialog"][aria-modal="true"]');
      if (nestedDialog) return;

      event.preventDefault();
      onClose();
    },
    [onClose],
  );

  useEffect(() => {
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [handleKeyDown]);

  const handleBackdropClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget) onClose();
  };

  const mobileTabMeta = mobileSelectedTab ? TABS.find((tab) => tab.id === mobileSelectedTab) : null;
  const titleId = "settings-dialog-title";

  return (
    <div
      ref={backdropRef}
      data-testid="settings-backdrop"
      className={`fixed inset-0 z-50 flex bg-black/50 ${
        isMobile ? "items-stretch justify-stretch" : "items-center justify-center"
      }`}
      onClick={handleBackdropClick}
    >
      <div
        ref={dialogRef}
        data-testid="settings-surface"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={
          isMobile
            ? "flex h-[100dvh] max-h-[100dvh] w-full flex-col overflow-hidden bg-surface"
            : "flex h-[85vh] max-h-[800px] w-[90vw] max-w-[960px] flex-row overflow-hidden rounded-xl border border-border bg-surface shadow-xl"
        }
      >
        {isMobile && (
          <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
            {mobileAnnouncement}
          </div>
        )}
        {isMobile ? (
          mobileSelectedTab !== null ? (
            <>
              <div className="flex flex-shrink-0 items-center gap-3 border-b border-border px-4 py-3">
                <button
                  ref={mobileBackButtonRef}
                  type="button"
                  data-autofocus
                  onClick={handleMobileBack}
                  aria-label="Back to settings"
                  className="-ml-1.5 rounded-md p-2.5 text-on-surface-secondary transition-colors hover:bg-surface-tertiary hover:text-on-surface"
                >
                  <ArrowLeft aria-hidden="true" className="h-5 w-5" />
                </button>
                <h2 id={titleId} className="text-lg font-bold text-on-surface">
                  {mobileTabMeta?.label ?? "Settings"}
                </h2>
              </div>
              <div data-testid="settings-content" className="min-h-0 flex-1 overflow-y-auto p-4">
                {renderTabContent(
                  mobileSelectedTab,
                  pendingInitialFocus,
                  handleInitialFocusApplied,
                )}
              </div>
            </>
          ) : (
            <>
              <div className="flex flex-shrink-0 items-center gap-3 border-b border-border px-4 py-3">
                <button
                  type="button"
                  data-autofocus
                  onClick={onClose}
                  aria-label="Close settings"
                  className="-ml-1.5 rounded-md p-2.5 text-on-surface-secondary transition-colors hover:bg-surface-tertiary hover:text-on-surface"
                >
                  <ArrowLeft aria-hidden="true" className="h-5 w-5" />
                </button>
                <h2 id={titleId} className="text-lg font-bold text-on-surface">
                  Settings
                </h2>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto">
                {MOBILE_SECTIONS.map((section) => (
                  <section key={section.label}>
                    <h3 className="px-5 pb-2 pt-5 text-xs font-semibold uppercase tracking-wider text-on-surface-secondary">
                      {section.label}
                    </h3>
                    {section.tabs.map((tabId) => {
                      const tab = TABS.find((candidate) => candidate.id === tabId)!;
                      return (
                        <button
                          type="button"
                          key={tab.id}
                          data-settings-mobile-tab={tab.id}
                          onClick={() => handleMobileTabChange(tab)}
                          aria-labelledby={`settings-mobile-tab-${tab.id}`}
                          aria-describedby={
                            tab.subtitle ? `settings-mobile-tab-${tab.id}-description` : undefined
                          }
                          className="flex w-full items-center gap-4 px-5 py-3.5 text-left transition-colors hover:bg-surface-secondary active:bg-surface-tertiary"
                        >
                          <span className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-xl bg-surface-tertiary text-on-surface-secondary">
                            {tab.mobileIcon}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span
                              id={`settings-mobile-tab-${tab.id}`}
                              className="block text-sm font-medium text-on-surface"
                            >
                              {tab.label}
                            </span>
                            {tab.subtitle && (
                              <span
                                id={`settings-mobile-tab-${tab.id}-description`}
                                className="mt-0.5 block text-xs text-on-surface-muted"
                              >
                                {tab.subtitle}
                              </span>
                            )}
                          </span>
                          <ChevronRight
                            aria-hidden="true"
                            className="h-4 w-4 flex-shrink-0 text-on-surface-muted"
                          />
                        </button>
                      );
                    })}
                  </section>
                ))}
              </div>
            </>
          )
        ) : (
          <>
            <div className="flex w-60 flex-shrink-0 flex-col border-r border-border bg-surface-secondary p-4">
              <h2 id={titleId} className="mb-4 px-2 text-lg font-bold text-on-surface">
                Settings
              </h2>
              <nav aria-label="Settings tabs" className="flex-1">
                <ul className="space-y-0.5">
                  {TABS.map((tab) => (
                    <li key={tab.id}>
                      <button
                        type="button"
                        onClick={() => handleTabChange(tab.id)}
                        aria-current={activeTab === tab.id ? "page" : undefined}
                        className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm transition-colors ${
                          activeTab === tab.id
                            ? "border-l-2 border-accent-action bg-surface-tertiary font-medium text-on-surface"
                            : "text-on-surface-secondary hover:bg-surface-tertiary hover:text-on-surface"
                        }`}
                      >
                        {tab.icon}
                        {tab.label}
                      </button>
                    </li>
                  ))}
                </ul>
              </nav>
            </div>

            <div className="flex min-w-0 flex-1 flex-col">
              <div className="flex items-center justify-between border-b border-border px-6 py-4">
                <h3 className="text-base font-semibold text-on-surface">
                  {TABS.find((tab) => tab.id === activeTab)?.label ?? "Settings"}
                </h3>
                <button
                  type="button"
                  data-autofocus
                  onClick={onClose}
                  aria-label="Close settings"
                  className="rounded-md p-1.5 text-on-surface-secondary transition-colors hover:bg-surface-tertiary hover:text-on-surface"
                >
                  <X aria-hidden="true" className="h-5 w-5" />
                </button>
              </div>
              <div data-testid="settings-content" className="min-h-0 flex-1 overflow-y-auto p-6">
                {renderTabContent(activeTab, pendingInitialFocus, handleInitialFocusApplied)}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
