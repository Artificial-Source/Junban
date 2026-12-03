import { isDesktop } from "../desktop/bridge";

// The native command allowlist admits the main document only at `/`.
// Desktop history stays in that document's fragment; hosted URLs remain real paths.
export function appHref(path: string): string {
  return isDesktop() ? `/#${path}` : path;
}

function desktopRoute(): string {
  const hash = window.location.hash;
  return hash.startsWith("#/") ? hash.slice(1) : "/";
}

export function appPathname(): string {
  return isDesktop() ? desktopRoute().split("?", 1)[0] : window.location.pathname;
}

export function appSearch(): string {
  if (!isDesktop()) return window.location.search;
  const route = desktopRoute();
  const index = route.indexOf("?");
  return index === -1 ? "" : route.slice(index);
}
