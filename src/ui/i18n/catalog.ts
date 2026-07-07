export type Locale = "en" | "en-XA";

export type MessageKey =
  | "nav.inbox"
  | "nav.today"
  | "nav.upcoming"
  | "nav.menu"
  | "nav.mobileNavigation"
  | "nav.aiAssistant"
  | "command.placeholder"
  | "command.noMatches"
  | "search.placeholder"
  | "search.noTasks";

export const DEFAULT_LOCALE: Locale = "en";
export const PSEUDO_LOCALE: Locale = "en-XA";

export const messages: Record<"en", Record<MessageKey, string>> = {
  en: {
    "nav.inbox": "Inbox",
    "nav.today": "Today",
    "nav.upcoming": "Upcoming",
    "nav.menu": "Menu",
    "nav.mobileNavigation": "Mobile navigation",
    "nav.aiAssistant": "AI assistant",
    "command.placeholder": "Type a command...",
    "command.noMatches": "No matching commands",
    "search.placeholder": "Search tasks...",
    "search.noTasks": "No tasks found",
  },
};
