declare const __JUNBAN_DESKTOP_SERVER_BUILD_VERSION__: string | undefined;

/** Build scripts replace this constant; source-mode servers never enter sidecar mode. */
export function getDesktopServerBuildVersion(): string {
  return typeof __JUNBAN_DESKTOP_SERVER_BUILD_VERSION__ === "string"
    ? __JUNBAN_DESKTOP_SERVER_BUILD_VERSION__
    : "0.0.0-development";
}
