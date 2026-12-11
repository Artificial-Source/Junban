// Runs before the first paint of the desktop window (the page's CSP forbids inline script).
// The shell injects the saved theme; this seeds the theme hint the app reads at startup
// and reveals the placeholder in index.html in that theme's colours.
// Resolution must stay identical to applyThemeClass in src/ui/themes/manager.ts.
(function () {
  var theme = window.__JUNBAN_THEME__;
  if (typeof theme !== "string") return;
  try {
    localStorage.setItem("junban-theme", theme);
  } catch (_) {
    // The hint is optional; the app still applies the saved theme once settings load.
  }
  var root = document.documentElement;
  if (theme === "system" || (theme !== "light" && theme !== "dark" && theme !== "nord")) {
    theme = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  if (theme === "dark" || theme === "nord") root.classList.add(theme);
  root.setAttribute("data-startup", "");
})();
