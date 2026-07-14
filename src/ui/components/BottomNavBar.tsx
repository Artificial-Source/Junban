import { useRef, useCallback } from "react";
import { Inbox, CalendarDays, Clock, Menu, MessageCircle } from "lucide-react";
import { t, type MessageKey } from "../i18n/index.js";

interface BottomNavBarProps {
  currentView: string;
  onNavigate: (view: string) => void;
  onMenuOpen: () => void;
  onOpenVoice: () => void;
  inboxCount?: number;
  todayCount?: number;
}

const LEFT_ITEMS = [
  { id: "inbox", labelKey: "nav.inbox", icon: Inbox, countKey: "inbox" as const },
  { id: "today", labelKey: "nav.today", icon: CalendarDays, countKey: "today" as const },
] as const;

const RIGHT_ITEMS = [
  { id: "upcoming", labelKey: "nav.upcoming", icon: Clock, countKey: null },
] as const;

const LONG_PRESS_MS = 400;

export function BottomNavBar({
  currentView,
  onNavigate,
  onMenuOpen,
  onOpenVoice,
  inboxCount,
  todayCount,
}: BottomNavBarProps) {
  const counts: Record<string, number | undefined> = { inbox: inboxCount, today: todayCount };
  const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const didLongPress = useRef(false);

  const handlePointerDown = useCallback(() => {
    didLongPress.current = false;
    longPressTimer.current = setTimeout(() => {
      didLongPress.current = true;
      onOpenVoice();
    }, LONG_PRESS_MS);
  }, [onOpenVoice]);

  const handlePointerUp = useCallback(() => {
    if (longPressTimer.current) {
      clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
  }, []);

  const handleAiClick = useCallback(() => {
    if (!didLongPress.current) {
      onNavigate("ai-chat");
    }
    didLongPress.current = false;
  }, [onNavigate]);

  const handlePointerCancel = useCallback(() => {
    if (longPressTimer.current) {
      clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
  }, []);

  const renderNavItem = (item: {
    id: string;
    labelKey: MessageKey;
    icon: typeof Inbox;
    countKey: "inbox" | "today" | null;
  }) => {
    const Icon = item.icon;
    const label = t(item.labelKey);
    const isActive = currentView === item.id;
    const count = item.countKey ? counts[item.countKey] : undefined;
    return (
      <button
        key={item.id}
        onClick={() => onNavigate(item.id)}
        aria-current={isActive ? "page" : undefined}
        className={`flex-1 flex flex-col items-center justify-center gap-0.5 min-h-[44px] transition-colors ${
          isActive ? "text-accent-foreground" : "text-on-surface-muted"
        }`}
      >
        <span className="relative">
          <Icon size={20} strokeWidth={isActive ? 2.25 : 1.75} />
          {count !== undefined && count > 0 && (
            <span className="absolute -top-1.5 -right-2.5 min-w-[16px] h-4 px-1 flex items-center justify-center text-[10px] font-bold bg-accent-action text-on-accent-action rounded-full">
              {count > 99 ? "99+" : count}
            </span>
          )}
        </span>
        <span className="text-[10px] font-medium">{label}</span>
      </button>
    );
  };

  return (
    <nav
      aria-label={t("nav.mobileNavigation")}
      className="fixed bottom-0 left-0 right-0 z-40 md:hidden border-t border-border bg-surface pb-safe"
    >
      <div className="flex items-stretch h-[--height-bottom-nav]">
        {LEFT_ITEMS.map(renderNavItem)}

        {/* Center AI button — raised accent orb */}
        <div className="flex-1 flex items-center justify-center">
          <button
            onClick={handleAiClick}
            onPointerDown={handlePointerDown}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerCancel}
            onContextMenu={(e) => e.preventDefault()}
            aria-label={t("nav.aiAssistant")}
            className={`-mt-5 w-12 h-12 rounded-full shadow-lg flex items-center justify-center transition-all active:scale-95 ${
              currentView === "ai-chat"
                ? "bg-accent-action text-on-accent-action shadow-accent-action/30"
                : "bg-accent-action text-on-accent-action shadow-accent-action/20"
            }`}
          >
            <MessageCircle size={22} />
          </button>
        </div>

        {RIGHT_ITEMS.map(renderNavItem)}
        <button
          onClick={onMenuOpen}
          aria-label={t("nav.menu")}
          className="flex-1 flex flex-col items-center justify-center gap-0.5 min-h-[44px] text-on-surface-muted transition-colors"
        >
          <Menu size={20} strokeWidth={1.75} />
          <span className="text-[10px] font-medium">{t("nav.menu")}</span>
        </button>
      </div>
    </nav>
  );
}
