/** Shared desktop rail and mobile drawer navigation. */
import { useId, useState, useMemo, type ComponentType, type MouseEvent } from "react";
import {
  Inbox,
  CalendarDays,
  Clock,
  SlidersHorizontal,
  ChevronDown,
  ChevronRight,
  ChevronLeft,
  Plus,
  Search,
  CalendarRange,
  Archive,
  CircleCheck,
  CircleX,
  Zap,
  Compass,
  BarChart3,
  MessageSquare,
  Settings,
  GripVertical,
  Puzzle,
  Keyboard,
  Star,
  Pencil,
} from "lucide-react";
import {
  routeToPath,
  settingsToPath,
  type View,
  type AppRoute,
  type NavigateTarget,
} from "../hooks/useRouting";
import { formatShortcutBinding } from "../hooks/useChord";
import { appHref } from "../lib/routeLocation";
import type { CatalogResponse, ProjectDto, SavedFilterDto } from "../api/client";
import { PluginSidebarPanels } from "../plugins/contributions";
import { useWorkspace } from "../context/WorkspaceContext";

interface NavItem {
  route: AppRoute;
  label: string;
  icon: ComponentType<{
    size?: number;
    strokeWidth?: number;
    "aria-hidden"?: boolean;
  }>;
  countKey?: "inbox" | "today";
}

const NAV_ITEMS: NavItem[] = [
  { route: { name: "inbox" }, label: "Inbox", icon: Inbox, countKey: "inbox" },
  { route: { name: "today" }, label: "Today", icon: CalendarDays, countKey: "today" },
  { route: { name: "upcoming" }, label: "Upcoming", icon: Clock },
];

const FILTERS_NAV_ITEM: NavItem = {
  route: { name: "filters-labels" },
  label: "Filters & Labels",
  icon: SlidersHorizontal,
};

const PHASE_2_NAV_ITEMS = [...NAV_ITEMS, FILTERS_NAV_ITEM];

const MORE_NAV_ITEMS: NavItem[] = [
  FILTERS_NAV_ITEM,
  { route: { name: "someday" }, label: "Someday / Maybe", icon: Archive },
  { route: { name: "completed" }, label: "Completed", icon: CircleCheck },
  { route: { name: "cancelled" }, label: "Cancelled", icon: CircleX },
  { route: { name: "dopamine-menu" }, label: "Quick Wins", icon: Zap },
];

/** First-party Phase 3 tools — after projects, matching legacy plugin slot order. */
const TOOL_NAV_ITEMS: NavItem[] = [
  { route: { name: "calendar" }, label: "Calendar", icon: CalendarRange },
  { route: { name: "matrix" }, label: "Matrix", icon: Compass },
  { route: { name: "stats" }, label: "Stats", icon: BarChart3 },
  { route: { name: "timeblocking" }, label: "Timeblocking", icon: CalendarDays },
];

const AI_NAV_ITEM: NavItem = {
  route: { name: "ai-chat" },
  label: "AI Assistant",
  icon: MessageSquare,
};
const FAVORITABLE = [...NAV_ITEMS, ...MORE_NAV_ITEMS, ...TOOL_NAV_ITEMS, AI_NAV_ITEM];
const OPTIONAL_VIEWS = [
  "calendar",
  "completed",
  "stats",
  "someday",
  "cancelled",
  "matrix",
  "dopamine-menu",
];
const MORE_VIEWS_PREFERENCE = "junban.sidebar.more-views.v1";

function initialMorePreference(): boolean | null {
  try {
    const stored = localStorage.getItem(MORE_VIEWS_PREFERENCE);
    return stored === "open" ? true : stored === "closed" ? false : null;
  } catch {
    return null;
  }
}

interface SidebarProps {
  currentView: View;
  currentRoute: AppRoute;
  onNavigate: (target: NavigateTarget) => void;
  onAddTask: () => void;
  onSearch: () => void;
  collapsed: boolean;
  onToggleCollapsed?: () => void;
  catalog: CatalogResponse | null;
  pristine?: boolean;
  mobile?: boolean;
  searchBinding?: string;
  addBinding?: string;
  reviewActions?: readonly { label: string; icon: NavItem["icon"]; onClick: () => void }[];
  /** Omit when a real count is unavailable — never pass a fabricated zero. */
  inboxCount?: number;
  todayCount?: number;
  onOpenProjectModal: (project?: ProjectDto) => void;
  /** Render only the immutable Phase 2 visual authority chrome. */
  phase2VisualFixture?: boolean;
  /** Align explicit Phase 3 evidence with the legacy plugin row gutter. */
  phase3VisualFixture?: boolean;
  /** Server-confirmed plugin tool/navigation contributions (namespaced). */
  pluginTools?: Array<{
    id: string;
    label: string;
    pluginId: string;
    surfaceId: string;
  }>;
}

export function Sidebar({
  currentView,
  currentRoute,
  onNavigate,
  onAddTask,
  onSearch,
  collapsed,
  onToggleCollapsed,
  catalog,
  pristine = false,
  mobile = false,
  searchBinding = "cmd+k",
  addBinding = "cmd+a",
  reviewActions = [],
  inboxCount,
  todayCount,
  onOpenProjectModal,
  phase2VisualFixture: qaPhase2 = false,
  phase3VisualFixture: qaPhase3 = false,
  pluginTools = [],
}: SidebarProps) {
  const phase2VisualFixture = __JUNBAN_QA__ && qaPhase2;
  const phase3VisualFixture = __JUNBAN_QA__ && qaPhase3;
  const { settings, saveSettings, showToast } = useWorkspace();
  const [savingView, setSavingView] = useState(false);
  const filtersVisible = settings?.workflow?.filters_enabled !== false;
  const visible = (name: string) =>
    (name !== "filters-labels" || filtersVisible) &&
    (!OPTIONAL_VIEWS.includes(name) ||
      !settings?.visible_views ||
      settings.visible_views.includes(name));
  const favoriteViews = FAVORITABLE.filter(
    ({ route }) => visible(route.name) && settings?.favorite_views?.includes(route.name),
  );
  async function pin(view: string, favorite: boolean) {
    if (savingView) return;
    setSavingView(true);
    try {
      await saveSettings({ favorite_view: { view, favorite } });
    } catch {
      showToast("error", "Could not update favorite views.");
    } finally {
      setSavingView(false);
    }
  }
  const [projectsExpanded, setProjectsExpanded] = useState(true);
  const [filtersExpanded, setFiltersExpanded] = useState(true);
  const [morePreference, setMorePreference] = useState(initialMorePreference);
  const moreId = useId();
  const projectsId = useId();
  const filtersId = useId();
  const currentPath = routeToPath(currentRoute);
  const [routeDisclosure, setRouteDisclosure] = useState({ path: currentPath, closed: false });
  if (routeDisclosure.path !== currentPath) {
    setRouteDisclosure({ path: currentPath, closed: false });
  }
  const closedHere = routeDisclosure.path === currentPath && routeDisclosure.closed;
  const moreActive =
    currentView === "plugin-view" ||
    currentView === "ai-chat" ||
    TOOL_NAV_ITEMS.some((item) => item.route.name === currentView) ||
    MORE_NAV_ITEMS.some((item) => item.route.name === currentView);
  const moreOpen =
    !collapsed &&
    ((moreActive && !closedHere) || (morePreference ?? (catalog !== null && !pristine)));

  function toggleMore() {
    const next = !moreOpen;
    if (collapsed) onToggleCollapsed?.();
    setMorePreference(next);
    setRouteDisclosure({ path: currentPath, closed: !next });
    try {
      localStorage.setItem(MORE_VIEWS_PREFERENCE, next ? "open" : "closed");
    } catch {
      // The current sidebar still remembers the choice.
    }
  }

  const countMap: Record<string, number | undefined> = {
    inbox: inboxCount,
    today: todayCount,
  };

  const projects = useMemo(
    () =>
      (catalog?.projects ?? [])
        .filter((p) => !p.archived)
        .sort((a, b) => a.sort_order - b.sort_order),
    [catalog],
  );

  const savedFilters = useMemo(
    () => [...(catalog?.saved_filters ?? [])].sort((a, b) => a.sort_order - b.sort_order),
    [catalog],
  );

  // Build a project tree from flat list.
  const projectTree = useMemo(() => {
    const byParent = new Map<string | null, ProjectDto[]>();
    const active = new Set(projects.map((p) => p.id));
    for (const p of projects) {
      const parentKey = p.parent_id && active.has(p.parent_id) ? p.parent_id : null;
      const list = byParent.get(parentKey) ?? [];
      list.push(p);
      byParent.set(parentKey, list);
    }
    return byParent;
  }, [projects]);

  const progressByProject = useMemo(
    () => new Map(catalog?.project_progress?.map((p) => [p.project_id, p])),
    [catalog?.project_progress],
  );
  const favoriteProjects = projects.filter((p) => p.favorite);
  const archivedProjects = catalog?.projects.filter((p) => p.archived) ?? [];

  function followRoute(event: MouseEvent<HTMLAnchorElement>, target: NavigateTarget) {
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
    onNavigate(target);
  }

  function renderNavItem(item: NavItem, touch = mobile, inFavorites = false) {
    const { route, label, icon: Icon, countKey } = item;
    const isActive = currentView === route.name;
    const favorite = !!settings?.favorite_views?.includes(route.name);
    if (!visible(route.name) || (favorite && !inFavorites && !collapsed)) return null;
    const count = countKey
      ? (countMap[countKey] ??
        (phase3VisualFixture ? { inbox: 2, today: 11 }[countKey] : undefined))
      : undefined;
    const legacyGutter = phase3VisualFixture && !collapsed && !touch;

    const link = (
      <a
        key={route.name}
        href={appHref(routeToPath(route))}
        onClick={(event) => followRoute(event, route.name)}
        aria-current={isActive ? "page" : undefined}
        aria-label={collapsed ? label : undefined}
        className={`group relative flex items-center rounded-md px-3 py-1.5 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus ${
          legacyGutter ? "ml-[26px] w-[calc(100%-26px)]" : "w-full"
        } ${touch ? "min-h-11" : ""} ${collapsed ? "justify-center" : "gap-3"} ${
          isActive
            ? "bg-accent-action/10 text-accent-foreground font-medium"
            : "text-on-surface-secondary hover:bg-surface-tertiary hover:text-on-surface"
        }`}
        title={collapsed ? label : undefined}
      >
        {legacyGutter && (
          <GripVertical
            aria-hidden="true"
            size={12}
            className="absolute -left-6 text-on-surface-muted/55"
          />
        )}
        <Icon size={18} strokeWidth={isActive ? 2.25 : 1.75} aria-hidden={true} />
        {!collapsed && <span className="flex-1">{label}</span>}
        {!collapsed && typeof count === "number" && count > 0 && (
          <span className="text-xs tabular-nums text-on-surface-muted">{count}</span>
        )}
        {collapsed && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute left-full top-1/2 z-50 ml-2 -translate-y-1/2 whitespace-nowrap rounded-md border border-border bg-surface px-2 py-1 text-xs text-on-surface opacity-0 shadow-md transition-opacity group-hover:opacity-100"
          >
            {label}
          </span>
        )}
      </a>
    );
    if (!settings || collapsed || phase2VisualFixture || phase3VisualFixture) return link;
    const labelAction = favorite ? `Unpin ${label}` : `Pin ${label}`;
    return (
      <div key={route.name} className="group/pin flex min-w-0 items-center">
        {link}
        <button
          disabled={savingView}
          type="button"
          aria-label={labelAction}
          title={labelAction}
          onClick={() => void pin(route.name, !favorite)}
          className="rounded p-2 text-on-surface-muted hover:text-accent-foreground md:p-1 md:opacity-0 md:group-hover/pin:opacity-100 md:group-focus-within/pin:opacity-100"
        >
          <Star size={14} fill={favorite ? "currentColor" : "none"} />
        </button>
      </div>
    );
  }

  function renderProjectNode(project: ProjectDto, depth: number, shallow = false): React.ReactNode {
    const isActive = currentRoute.name === "project" && currentRoute.projectId === project.id;
    const children = shallow ? [] : (projectTree.get(project.id) ?? []);
    const progress = progressByProject.get(project.id);
    const visualProgress =
      phase3VisualFixture && depth === 0
        ? {
            "Website Redesign": { count: 1, ratio: 0.08 },
            Documentation: { count: 6, ratio: 0 },
            Community: { count: 5, ratio: 0 },
          }[project.name]
        : progress && progress.total > 0
          ? {
              count: progress.total - progress.completed,
              ratio: progress.completed / progress.total,
            }
          : undefined;
    const route: AppRoute = {
      name: "project",
      projectId: project.id,
      layout:
        project.view === "board" && settings?.workflow?.board_enabled === false
          ? "list"
          : project.view,
    };

    return (
      <li key={project.id}>
        <div className="group/project flex min-w-0 items-center">
          <a
            href={appHref(routeToPath(route))}
            onClick={(event) => followRoute(event, route)}
            aria-label={project.name}
            aria-current={isActive ? "page" : undefined}
            className={`group relative min-w-0 flex-1 text-left py-1.5 rounded-md text-sm flex items-center transition-colors ${
              collapsed ? "justify-center px-2" : `gap-2 px-3 ${mobile ? "min-h-11" : ""}`
            } ${
              isActive
                ? "bg-accent-action/10 text-accent-foreground font-medium"
                : "text-on-surface-secondary hover:bg-surface-tertiary hover:text-on-surface"
            }`}
            style={
              collapsed
                ? undefined
                : {
                    paddingLeft: `${(phase3VisualFixture ? 2.125 : 0.75) + depth * 0.75}rem`,
                  }
            }
            title={collapsed ? project.name : undefined}
          >
            {phase3VisualFixture && depth === 0 && !collapsed && (
              <GripVertical
                aria-hidden="true"
                size={12}
                className="absolute left-1 text-on-surface-muted/55"
              />
            )}
            {project.icon ? (
              <span aria-hidden="true" className="max-w-6 truncate">
                {project.icon}
              </span>
            ) : (
              project.color && (
                <span
                  aria-hidden="true"
                  className="h-2 w-2 rounded-full flex-shrink-0"
                  style={{ backgroundColor: project.color }}
                />
              )
            )}
            {!collapsed && <span className="flex-1 truncate">{project.name}</span>}
            {visualProgress && !collapsed && (
              <span
                role={progress ? "progressbar" : undefined}
                aria-hidden={progress ? undefined : true}
                aria-label={progress ? `${project.name} progress` : undefined}
                aria-valuenow={progress?.completed}
                aria-valuemin={progress ? 0 : undefined}
                aria-valuemax={progress?.total}
                aria-valuetext={
                  progress ? `${progress.completed} of ${progress.total} completed` : undefined
                }
                title={
                  progress ? `${progress.completed} of ${progress.total} completed` : undefined
                }
                className={
                  phase3VisualFixture
                    ? "absolute -right-3 flex w-[60px] items-center gap-1.5"
                    : "flex w-12 shrink-0 items-center gap-1.5"
                }
              >
                <span className="h-1 flex-1 overflow-hidden rounded-full bg-surface-tertiary">
                  <span
                    className="block h-full rounded-full bg-accent-action/70"
                    style={{ width: `${visualProgress.ratio * 100}%` }}
                  />
                </span>
                <span className="w-2 text-right text-xs tabular-nums text-on-surface-muted">
                  {visualProgress.count}
                </span>
              </span>
            )}
            {collapsed && (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute left-full top-1/2 z-50 ml-2 -translate-y-1/2 whitespace-nowrap rounded-md border border-border bg-surface px-2 py-1 text-xs text-on-surface opacity-0 shadow-md transition-opacity group-hover:opacity-100"
              >
                {project.name}
              </span>
            )}
          </a>
          {!shallow && !collapsed && !phase2VisualFixture && !phase3VisualFixture && (
            <button
              aria-label={`Edit project ${project.name}`}
              title="Edit project"
              onClick={() => onOpenProjectModal(project)}
              className="rounded p-2 text-on-surface-muted hover:text-on-surface md:p-1 md:opacity-0 md:group-hover/project:opacity-100 md:group-focus-within/project:opacity-100"
            >
              <Pencil size={13} />
            </button>
          )}
        </div>
        {children.length > 0 && !collapsed && (
          <ul className="space-y-0.5">
            {children.map((child) => renderProjectNode(child, depth + 1))}
          </ul>
        )}
      </li>
    );
  }

  const rootProjects = projectTree.get(null) ?? [];

  return (
    <aside
      aria-label="Main navigation"
      className={`relative z-20 h-full min-h-0 max-h-full max-w-full border-r border-border bg-surface-secondary flex flex-col transition-[width] duration-200 ease-out motion-reduce:transition-none ${
        collapsed ? "w-16 overflow-visible" : "w-sidebar overflow-y-auto overflow-x-hidden"
      }`}
    >
      {/* Header */}
      <div className={`shrink-0 py-4 ${collapsed ? "px-2" : "px-4"}`}>
        <div className={`flex items-center ${collapsed ? "justify-center" : "justify-between"}`}>
          {!collapsed ? (
            <div className="flex items-center gap-2">
              <img
                src="/images/logo.svg"
                alt="Junban logo"
                className="h-7 w-7 shrink-0 rounded-md ring-1 ring-border/60 bg-white object-contain p-1"
              />
              <h2 className="text-base font-bold text-on-surface tracking-tight">Junban</h2>
            </div>
          ) : (
            <img
              src="/images/logo.svg"
              alt="Junban logo"
              className="h-7 w-7 shrink-0 rounded-md ring-1 ring-border/60 bg-white object-contain p-1"
            />
          )}
          {onToggleCollapsed && !collapsed && (
            <button
              onClick={onToggleCollapsed}
              aria-label="Collapse sidebar"
              className="hidden md:inline-flex p-1.5 rounded-md text-on-surface-muted hover:bg-surface-tertiary hover:text-on-surface transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
            >
              <ChevronLeft size={16} aria-hidden="true" />
            </button>
          )}
          {onToggleCollapsed && collapsed && (
            <button
              onClick={onToggleCollapsed}
              aria-label="Expand sidebar"
              className="mt-2 p-1.5 rounded-md text-on-surface-muted hover:bg-surface-tertiary hover:text-on-surface transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
            >
              <ChevronRight size={16} aria-hidden="true" />
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={onAddTask}
          aria-label="Add task"
          title={
            !mobile && !phase2VisualFixture && !phase3VisualFixture
              ? `Add task (${formatShortcutBinding(addBinding)})`
              : undefined
          }
          className={`mt-3 flex w-full items-center rounded-lg bg-accent-action text-sm font-medium text-on-accent-action transition-colors hover:bg-accent-action-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus ${
            collapsed ? "justify-center p-2" : "gap-2 px-3 py-2"
          } ${mobile ? "min-h-11" : ""}`}
        >
          <Plus size={18} aria-hidden="true" />
          {!collapsed && "Add task"}
        </button>
        <button
          type="button"
          onClick={onSearch}
          aria-label={collapsed ? "Search" : undefined}
          className={`mt-2 flex w-full items-center rounded-md text-sm text-on-surface-muted transition-colors hover:bg-surface-tertiary hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus ${
            collapsed ? "justify-center p-2" : "gap-2 px-3 py-1.5"
          } ${mobile ? "min-h-11" : ""}`}
        >
          <Search size={16} aria-hidden="true" />
          {!collapsed && (
            <>
              <span className="flex-1 text-left">Search</span>
              <kbd
                aria-hidden="true"
                className="hidden sm:inline text-[0.625rem] font-mono px-1.5 py-0.5 rounded bg-surface-tertiary text-on-surface-muted border border-border/50"
              >
                {formatShortcutBinding(searchBinding)}
              </kbd>
            </>
          )}
        </button>
      </div>

      <nav
        aria-label="Views"
        className={`flex-1 shrink-0 flex flex-col ${collapsed ? "px-2" : "px-3"}`}
      >
        <div className="flex-1 shrink-0 scrollbar-hide space-y-0.5">
          {(phase2VisualFixture ? PHASE_2_NAV_ITEMS : NAV_ITEMS).map((item) => renderNavItem(item))}

          {phase3VisualFixture && !collapsed && (
            <div className="mt-5 md:hidden">
              <h3 className="mb-1 px-3 text-[0.6875rem] font-semibold uppercase tracking-wider text-on-surface-muted">
                More views
              </h3>
              <ul className="space-y-0.5">
                {MORE_NAV_ITEMS.map((item) => (
                  <li key={item.route.name}>{renderNavItem(item, true)}</li>
                ))}
              </ul>
            </div>
          )}

          {!collapsed && favoriteViews.length > 0 && (
            <section aria-label="Favorite views" className="mt-5">
              <h3 className="mb-1 px-3 text-[0.6875rem] font-semibold uppercase tracking-wider text-on-surface-muted">
                Favorite views
              </h3>
              {favoriteViews.map((item) => renderNavItem(item, mobile, true))}
            </section>
          )}
          {!collapsed && favoriteProjects.length > 0 && (
            <section aria-label="Favorite projects" className="mt-5">
              <h3 className="mb-1 px-3 text-[0.6875rem] font-semibold uppercase tracking-wider text-on-surface-muted">
                Favorites
              </h3>
              <ul>{favoriteProjects.map((p) => renderProjectNode(p, 0, true))}</ul>
            </section>
          )}

          {/* My Projects section */}
          {!collapsed && (
            <div>
              <div className="flex items-center mt-5 mb-1 px-3">
                <button
                  type="button"
                  onClick={() => setProjectsExpanded(!projectsExpanded)}
                  aria-expanded={projectsExpanded}
                  aria-controls={projectsId}
                  className={`flex items-center gap-1 text-[0.6875rem] font-semibold text-on-surface-muted uppercase tracking-wider text-left hover:text-on-surface-secondary transition-colors flex-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus ${
                    phase3VisualFixture ? "pl-[22px]" : ""
                  } ${mobile ? "min-h-11" : "min-h-6"}`}
                >
                  {projectsExpanded ? (
                    <ChevronDown size={12} aria-hidden="true" />
                  ) : (
                    <ChevronRight size={12} aria-hidden="true" />
                  )}
                  My Projects
                </button>
                <button
                  type="button"
                  onClick={() => onOpenProjectModal()}
                  aria-label="New project"
                  title="New project"
                  className={`flex items-center justify-center rounded text-on-surface-muted hover:text-on-surface transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus ${mobile ? "size-11" : "size-6"}`}
                >
                  <Plus size={14} aria-hidden="true" />
                </button>
              </div>
              {projectsExpanded && (
                <ul id={projectsId} className="space-y-0.5">
                  {rootProjects.length ? (
                    rootProjects.map((project) => renderProjectNode(project, 0))
                  ) : catalog ? (
                    <li className="px-3 py-1 text-xs text-on-surface-muted">No projects yet</li>
                  ) : null}
                </ul>
              )}
              {projectsExpanded && archivedProjects.length > 0 && (
                <details className="mt-1 px-3 text-xs text-on-surface-muted">
                  <summary className="cursor-pointer rounded py-1">Archived projects</summary>
                  <ul>
                    {archivedProjects.map((p) => (
                      <li key={p.id}>
                        <button
                          className="w-full truncate rounded px-2 py-1.5 text-left hover:bg-surface-tertiary"
                          aria-label={`Edit archived project ${p.name}`}
                          onClick={() => onOpenProjectModal(p)}
                        >
                          {p.name}
                        </button>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          )}

          {!phase2VisualFixture && (
            <div className={`${collapsed ? "" : "mt-5"} space-y-0.5`}>
              {!phase3VisualFixture && (
                <button
                  type="button"
                  onClick={toggleMore}
                  aria-label={collapsed ? "More views" : undefined}
                  aria-expanded={moreOpen}
                  aria-controls={moreId}
                  title={collapsed ? "More views" : undefined}
                  className={`flex w-full items-center rounded-md px-3 py-1.5 text-left text-sm font-medium text-on-surface-secondary transition-colors hover:bg-surface-tertiary hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus ${mobile ? "min-h-11" : ""} ${collapsed ? "justify-center" : "gap-2"}`}
                >
                  {moreOpen ? (
                    <ChevronDown size={16} aria-hidden="true" />
                  ) : (
                    <ChevronRight size={16} aria-hidden="true" />
                  )}
                  {!collapsed && "More views"}
                </button>
              )}
              <div id={moreId} hidden={!phase3VisualFixture && !moreOpen} className="space-y-0.5">
                {TOOL_NAV_ITEMS.map((item) => renderNavItem(item))}
                {!phase3VisualFixture && MORE_NAV_ITEMS.map((item) => renderNavItem(item))}
                {!phase3VisualFixture && renderNavItem(AI_NAV_ITEM)}
                {pluginTools.map((item) => {
                  const route: AppRoute = {
                    name: "plugin-view",
                    pluginId: item.pluginId,
                    surfaceId: item.surfaceId,
                  };
                  const isActive =
                    currentRoute.name === "plugin-view" &&
                    currentRoute.pluginId === item.pluginId &&
                    currentRoute.surfaceId === item.surfaceId;
                  return (
                    <a
                      key={item.id}
                      href={appHref(routeToPath(route))}
                      onClick={(event) => followRoute(event, route)}
                      aria-label={collapsed ? item.label : undefined}
                      aria-current={isActive ? "page" : undefined}
                      className={`group relative flex items-center rounded-md px-3 py-1.5 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus ${
                        phase3VisualFixture && !collapsed
                          ? "ml-[26px] w-[calc(100%-26px)]"
                          : "w-full"
                      } ${mobile ? "min-h-11" : ""} ${collapsed ? "justify-center" : "gap-3"} ${
                        isActive
                          ? "bg-accent-action/10 text-accent-foreground font-medium"
                          : "text-on-surface-secondary hover:bg-surface-tertiary hover:text-on-surface"
                      }`}
                      title={collapsed ? item.label : undefined}
                    >
                      <Puzzle size={18} strokeWidth={isActive ? 2.25 : 1.75} aria-hidden="true" />
                      {!collapsed && <span className="flex-1">{item.label}</span>}
                    </a>
                  );
                })}
                {reviewActions.map(({ label, icon: Icon, onClick }) => (
                  <button
                    key={label}
                    type="button"
                    onClick={onClick}
                    className={`flex w-full items-center gap-3 rounded-md px-3 py-1.5 text-left text-sm text-on-surface-secondary transition-colors hover:bg-surface-tertiary hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus ${mobile ? "min-h-11" : ""}`}
                  >
                    <Icon size={18} strokeWidth={1.75} aria-hidden={true} />
                    {label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Server-confirmed declarative plugin panels (desktop + mobile drawer share this tree). */}
          {!phase2VisualFixture ? <PluginSidebarPanels collapsed={collapsed} /> : null}

          {/* Saved Filters section */}
          {!collapsed && filtersVisible && savedFilters.length > 0 && (
            <div>
              <div className="flex items-center mt-5 mb-1 px-3">
                <button
                  type="button"
                  onClick={() => setFiltersExpanded(!filtersExpanded)}
                  aria-expanded={filtersExpanded}
                  aria-controls={filtersId}
                  className="flex min-h-6 items-center gap-1 text-[0.6875rem] font-semibold text-on-surface-muted uppercase tracking-wider text-left hover:text-on-surface-secondary transition-colors flex-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
                >
                  {filtersExpanded ? (
                    <ChevronDown size={12} aria-hidden="true" />
                  ) : (
                    <ChevronRight size={12} aria-hidden="true" />
                  )}
                  My Filters
                </button>
              </div>
              {filtersExpanded && (
                <ul id={filtersId} className="space-y-0.5">
                  {savedFilters.map((filter: SavedFilterDto) => {
                    const isActive =
                      currentRoute.name === "saved-filter" && currentRoute.filterId === filter.id;
                    const route: AppRoute = { name: "saved-filter", filterId: filter.id };
                    return (
                      <li key={filter.id}>
                        <a
                          href={appHref(routeToPath(route))}
                          onClick={(event) => followRoute(event, route)}
                          aria-current={isActive ? "page" : undefined}
                          className={`flex w-full items-center gap-2 rounded-md px-3 py-1.5 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus ${mobile ? "min-h-11" : ""} ${
                            isActive
                              ? "bg-accent-action/10 text-accent-foreground font-medium"
                              : "text-on-surface-secondary hover:bg-surface-tertiary hover:text-on-surface"
                          }`}
                        >
                          {filter.color && (
                            <span
                              aria-hidden="true"
                              className="h-2 w-2 rounded-full flex-shrink-0"
                              style={{ backgroundColor: filter.color }}
                            />
                          )}
                          <span className="flex-1 truncate">{filter.name}</span>
                        </a>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}
        </div>

        {!phase2VisualFixture && (
          <div
            className={`shrink-0 border-t border-border/60 ${collapsed ? "pt-2 pb-3" : "pt-3 pb-3"}`}
          >
            {!collapsed && (
              <h3 className="mb-1 px-3 text-[0.6875rem] font-semibold uppercase tracking-wider text-on-surface-muted">
                Workspace
              </h3>
            )}
            <ul className="space-y-0.5">
              {phase3VisualFixture && (
                <li>
                  <a
                    href={appHref(routeToPath({ name: "ai-chat" }))}
                    aria-label={collapsed ? "AI Chat" : undefined}
                    title={collapsed ? "AI Chat" : undefined}
                    onClick={(event) => followRoute(event, "ai-chat")}
                    aria-current={currentView === "ai-chat" ? "page" : undefined}
                    className={`group relative flex w-full items-center rounded-md px-3 py-1.5 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus ${
                      collapsed ? "justify-center" : "gap-3"
                    } ${
                      currentView === "ai-chat"
                        ? "bg-accent-action/10 text-accent-foreground font-medium"
                        : "text-on-surface-secondary hover:bg-surface-tertiary hover:text-on-surface"
                    }`}
                  >
                    <MessageSquare
                      size={18}
                      strokeWidth={currentView === "ai-chat" ? 2.25 : 1.75}
                      aria-hidden="true"
                    />
                    {!collapsed && <span>AI Chat</span>}
                    {collapsed && (
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute left-full top-1/2 z-50 ml-2 -translate-y-1/2 whitespace-nowrap rounded-md border border-border bg-surface px-2 py-1 text-xs text-on-surface opacity-0 shadow-md transition-opacity group-hover:opacity-100"
                      >
                        AI Chat
                      </span>
                    )}
                  </a>
                </li>
              )}
              <li>
                <a
                  href={appHref(settingsToPath())}
                  aria-label={collapsed ? "Settings" : undefined}
                  title={collapsed ? "Settings" : undefined}
                  onClick={(event) => followRoute(event, { name: "settings" })}
                  className={`group relative flex w-full items-center rounded-md px-3 py-1.5 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus ${
                    collapsed ? "justify-center" : "gap-3"
                  } ${mobile ? "min-h-11" : ""} text-on-surface-secondary hover:bg-surface-tertiary hover:text-on-surface`}
                >
                  <Settings size={18} strokeWidth={1.75} aria-hidden="true" />
                  {!collapsed && <span>Settings</span>}
                </a>
              </li>
              {!phase3VisualFixture && (
                <li>
                  <a
                    href={appHref(settingsToPath("keyboard"))}
                    aria-label={collapsed ? "Keyboard shortcuts" : undefined}
                    title={collapsed ? "Keyboard shortcuts" : undefined}
                    onClick={(event) => followRoute(event, { name: "settings", tab: "keyboard" })}
                    className={`flex w-full items-center rounded-md px-3 py-1.5 text-left text-sm text-on-surface-secondary transition-colors hover:bg-surface-tertiary hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus ${collapsed ? "justify-center" : "gap-3"} ${mobile ? "min-h-11" : ""}`}
                  >
                    <Keyboard size={18} strokeWidth={1.75} aria-hidden="true" />
                    {!collapsed && "Keyboard shortcuts"}
                  </a>
                </li>
              )}
            </ul>
          </div>
        )}
      </nav>
    </aside>
  );
}
