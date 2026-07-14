import {
  type ButtonHTMLAttributes,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type Ref,
} from "react";
import {
  Inbox,
  CalendarDays,
  Clock,
  ChevronDown,
  ChevronRight,
  SlidersHorizontal,
  GripVertical,
} from "lucide-react";
import type { GeneralSettings } from "../../context/SettingsContext.js";
import { PluginIcon } from "../PluginIcon.js";

export function CollapsedTooltip({ visible, label }: { visible: boolean; label: string }) {
  if (!visible) return null;

  return (
    <span
      role="tooltip"
      className="pointer-events-none absolute left-full top-1/2 z-50 ml-2 -translate-y-1/2 whitespace-nowrap rounded-md border border-border bg-surface px-2 py-1 text-xs text-on-surface opacity-0 shadow-md transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
    >
      {label}
    </span>
  );
}

export const NAV_ITEMS: Array<{
  id: string;
  label: string;
  icon: typeof Inbox;
  countKey?: "inbox" | "today";
}> = [
  { id: "inbox", label: "Inbox", icon: Inbox, countKey: "inbox" },
  { id: "today", label: "Today", icon: CalendarDays, countKey: "today" },
  { id: "upcoming", label: "Upcoming", icon: Clock },
  { id: "filters-labels", label: "Filters & Labels", icon: SlidersHorizontal },
];

export const CORE_VIEWS = new Set(["inbox", "today", "upcoming"]);

export const DEFAULT_SIDEBAR_ORDER = [
  "inbox",
  "today",
  "upcoming",
  "filters-labels",
  "favorite-views",
  "favorites",
  "projects",
  "my-views",
  "tools",
];

export const SECTION_IDS = new Set([
  "favorite-views",
  "favorites",
  "projects",
  "my-views",
  "tools",
]);

export const NAV_FEATURE_MAP: Record<string, keyof GeneralSettings> = {
  "filters-labels": "feature_filters_labels",
};

export type SidebarDragHandleProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  ref?: Ref<HTMLButtonElement>;
};

export function SortableNavItem({
  id,
  label: _label,
  children,
}: {
  id: string;
  label: string;
  children: ReactNode;
}) {
  // Startup-safe fallback wrapper. Dedicated handles are added by the lazy DnD path.
  return (
    <div data-nav-id={id} role="presentation" style={{ opacity: 1 }}>
      {children}
    </div>
  );
}

export function SortableSection({
  id,
  children,
}: {
  id: string;
  children: (dragHandleProps?: SidebarDragHandleProps) => ReactNode;
}) {
  return (
    <div role="presentation" data-section-id={id}>
      {children(undefined)}
    </div>
  );
}

export function SectionHeader({
  label,
  expanded,
  onToggle,
  controlsId,
  trailing,
  dragHandleProps,
}: {
  label: string;
  expanded: boolean;
  onToggle: () => void;
  controlsId: string;
  trailing?: ReactNode;
  dragHandleProps?: SidebarDragHandleProps;
}) {
  return (
    <div className="group/section flex items-center mt-5 mb-1 px-3">
      {dragHandleProps && (
        <button
          type="button"
          {...dragHandleProps}
          aria-label={`Reorder ${label} section`}
          className="flex h-6 w-6 -ml-1 mr-0.5 items-center justify-center rounded text-on-surface-muted/0 group-hover/section:text-on-surface-muted group-focus-within/section:text-on-surface-muted hover:!text-on-surface-secondary cursor-grab transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
        >
          <GripVertical size={12} />
        </button>
      )}
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        aria-controls={controlsId}
        className="flex min-h-6 items-center gap-1 text-[11px] font-semibold text-on-surface-muted uppercase tracking-wider text-left hover:text-on-surface-secondary transition-colors flex-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
      >
        {expanded ? (
          <ChevronDown size={12} aria-hidden="true" />
        ) : (
          <ChevronRight size={12} aria-hidden="true" />
        )}
        {label}
      </button>
      {trailing}
    </div>
  );
}

export function renderNavButton(
  _id: string,
  label: string,
  icon: typeof Inbox | string,
  isActive: boolean,
  onClick: () => void,
  collapsed: boolean,
  count?: number,
  onCtxMenu?: (e: ReactMouseEvent) => void,
) {
  return (
    <button
      onClick={onClick}
      onContextMenu={onCtxMenu}
      aria-current={isActive ? "page" : undefined}
      className={`group relative w-full text-left px-3 py-1.5 rounded-md text-sm flex items-center transition-colors ${
        collapsed ? "justify-center" : "gap-3"
      } ${
        isActive
          ? "bg-accent-action/10 text-accent-foreground font-medium"
          : "text-on-surface-secondary hover:bg-surface-tertiary hover:text-on-surface"
      }`}
    >
      {typeof icon === "string" ? (
        <PluginIcon
          icon={icon}
          size={18}
          iconClassName="w-[18px] flex-shrink-0"
          textClassName="text-lg leading-none w-[18px] text-center flex-shrink-0"
        />
      ) : (
        (() => {
          const Icon = icon;
          return <Icon size={18} strokeWidth={isActive ? 2.25 : 1.75} />;
        })()
      )}
      {!collapsed && <span className="flex-1">{label}</span>}
      {!collapsed && count !== undefined && count > 0 && (
        <span className="text-xs tabular-nums text-on-surface-muted">{count}</span>
      )}
      <CollapsedTooltip visible={collapsed} label={label} />
    </button>
  );
}
