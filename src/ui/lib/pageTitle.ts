/**
 * Page titles and the shared view-heading id that names the `<main>` landmark,
 * so assistive technology announces where a route change landed.
 */
import type { AppRoute } from "../hooks/useRouting";

/** The `<main>` landmark is labelled by whichever view heading carries this id. */
export const VIEW_HEADING_ID = "view-heading";

const APP_NAME = "Junban";

const ROUTE_TITLES: Record<
  Exclude<AppRoute["name"], "project" | "saved-filter" | "plugin-view">,
  string
> = {
  today: "Today",
  inbox: "Inbox",
  upcoming: "Upcoming",
  someday: "Someday / Maybe",
  completed: "Completed",
  cancelled: "Cancelled",
  search: "Search tasks",
  "filters-labels": "Filters & Labels",
  task: "Task",
  calendar: "Calendar",
  matrix: "Matrix",
  stats: "Productivity",
  "dopamine-menu": "Quick Wins",
  timeblocking: "Timeblocking",
  "ai-chat": "AI Assistant",
};

/** Names a route-specific title needs; missing entries fall back to a generic label. */
export type PageTitleNames = {
  projectName?: string | null;
  filterName?: string | null;
  pluginViewTitle?: string | null;
  settingsOpen?: boolean;
};

/** `document.title` for a route, e.g. "Today - Junban". */
export function pageTitle(route: AppRoute, names: PageTitleNames = {}): string {
  let page: string;
  if (names.settingsOpen) page = "Settings";
  else if (route.name === "project") page = names.projectName || "Project";
  else if (route.name === "saved-filter") page = names.filterName || "Filter";
  else if (route.name === "plugin-view") page = names.pluginViewTitle || "Plugin view";
  else page = ROUTE_TITLES[route.name];
  return `${page} - ${APP_NAME}`;
}
