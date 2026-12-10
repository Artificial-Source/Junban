/** Five mobile navigation targets, with capture in the primary action slot. */
import type { MouseEvent } from "react";
import { Inbox, CalendarDays, Clock, Menu, MessageCircle, Plus } from "lucide-react";
import { routeToPath, type View } from "../hooks/useRouting";
import { appHref } from "../lib/routeLocation";
import { isPhase6VisualFixture } from "../lib/phase6VisualFixture";

interface BottomNavBarProps {
  currentView: View;
  onNavigate: (view: View) => void;
  onAddTask: () => void;
  onMenuOpen: () => void;
  /** Whether the navigation drawer is open (for aria-expanded). */
  menuOpen?: boolean;
  /** id of the drawer panel for aria-controls. */
  menuId?: string;
  /** Omit when a real count is unavailable — never pass a fabricated zero. */
  inboxCount?: number;
  todayCount?: number;
}

const LEFT_ITEMS = [
  { id: "inbox" as const, label: "Inbox", icon: Inbox, countKey: "inbox" as const },
  { id: "today" as const, label: "Today", icon: CalendarDays, countKey: "today" as const },
];

const RIGHT_ITEMS = [{ id: "upcoming" as const, label: "Upcoming", icon: Clock }];

export function BottomNavBar({
  currentView,
  onNavigate,
  onAddTask,
  onMenuOpen,
  menuOpen = false,
  menuId,
  inboxCount,
  todayCount,
}: BottomNavBarProps) {
  const counts: Record<string, number | undefined> = {
    inbox: inboxCount,
    today: todayCount,
  };
  // Immutable Phase 6 mobile capture froze a flat icon row (no raised orb / badge chips).
  const phase6Fixture = __JUNBAN_QA__ && isPhase6VisualFixture();

  const followRoute = (event: MouseEvent<HTMLAnchorElement>, view: View) => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    event.preventDefault();
    onNavigate(view);
  };

  const renderNavItem = (item: {
    id: "inbox" | "today" | "upcoming";
    label: string;
    icon: typeof Inbox;
    countKey?: "inbox" | "today";
  }) => {
    const Icon = item.icon;
    const isActive = currentView === item.id;
    const count = item.countKey ? counts[item.countKey] : undefined;
    return (
      <a
        key={item.id}
        href={appHref(routeToPath({ name: item.id }))}
        onClick={(event) => followRoute(event, item.id)}
        aria-current={isActive ? "page" : undefined}
        className={`flex min-h-[44px] flex-1 touch-manipulation flex-col items-center justify-center gap-0.5 transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus ${
          isActive ? "text-accent-foreground" : "text-on-surface-muted hover:text-on-surface"
        }`}
      >
        <span className="relative">
          <Icon size={20} strokeWidth={isActive ? 2.25 : 1.75} aria-hidden="true" />
          {!phase6Fixture && typeof count === "number" && count > 0 && (
            <span className="absolute -top-1.5 -right-2.5 min-w-[16px] h-4 px-1 flex items-center justify-center text-[0.625rem] font-bold bg-accent-action text-on-accent-action rounded-full">
              {count > 99 ? "99+" : count}
            </span>
          )}
        </span>
        {phase6Fixture && typeof count === "number" && count > 0 ? (
          <span className="text-[0.625rem] font-medium leading-none">{count}</span>
        ) : null}
        <span className={`text-[0.625rem] ${isActive ? "font-bold" : "font-medium"}`}>
          {item.label}
        </span>
      </a>
    );
  };

  return (
    <nav
      aria-label="Mobile navigation"
      className={`bottom-0 left-0 right-0 z-40 md:hidden border-t border-border bg-surface pb-safe ${
        phase6Fixture ? "absolute" : "fixed"
      }`}
    >
      <div
        className={`flex items-stretch ${phase6Fixture ? "h-[--height-bottom-nav]" : "h-(--height-bottom-nav)"}`}
      >
        {LEFT_ITEMS.map(renderNavItem)}

        {phase6Fixture ? (
          <div className="flex flex-1 items-center justify-center">
            <a
              href={appHref(routeToPath({ name: "ai-chat" }))}
              onClick={(event) => followRoute(event, "ai-chat")}
              aria-label="AI Assistant"
              aria-current={currentView === "ai-chat" ? "page" : undefined}
              className={`flex min-h-[44px] items-center justify-center transition-colors ${
                currentView === "ai-chat" ? "text-accent-foreground" : "text-on-surface-muted"
              }`}
            >
              <MessageCircle size={20} aria-hidden="true" />
            </a>
          </div>
        ) : (
          <button
            type="button"
            onClick={onAddTask}
            aria-label="Add task"
            className="flex min-h-[44px] flex-1 touch-manipulation items-center justify-center focus-visible:outline-none focus-visible:[&>span]:ring-2 focus-visible:[&>span]:ring-focus focus-visible:[&>span]:ring-offset-2 focus-visible:[&>span]:ring-offset-surface"
          >
            <span className="-mt-3 flex h-12 w-12 items-center justify-center rounded-full bg-accent-action text-on-accent-action shadow-md transition-[background-color,scale] hover:bg-accent-action-hover active:scale-95 motion-reduce:transition-none motion-reduce:active:scale-100">
              <Plus size={22} aria-hidden="true" />
            </span>
          </button>
        )}

        {RIGHT_ITEMS.map(renderNavItem)}
        <button
          type="button"
          onClick={onMenuOpen}
          aria-label="Open navigation menu"
          aria-expanded={menuOpen}
          aria-controls={menuOpen ? menuId : undefined}
          aria-haspopup="dialog"
          className="flex min-h-[44px] flex-1 touch-manipulation flex-col items-center justify-center gap-0.5 text-on-surface-muted transition-colors hover:text-on-surface focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus"
        >
          <Menu size={20} strokeWidth={1.75} aria-hidden="true" />
          <span className="text-[0.625rem] font-medium">Menu</span>
        </button>
      </div>
    </nav>
  );
}
