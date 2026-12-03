interface CompletionOrigin {
  x: number;
  y: number;
}

function reducedMotion() {
  return (
    document.documentElement.classList.contains("reduce-motion") ||
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
  );
}

/** Animate at the original checkbox, even when the committed row has just left its list. */
export function completionOrigin(control: HTMLElement): CompletionOrigin | null {
  if (!control.animate || reducedMotion()) return null;
  const rect = control.getBoundingClientRect();
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}

export function playCompletionBurst(origin: CompletionOrigin | null) {
  if (!origin || reducedMotion()) return;
  const ring = document.createElement("span");
  ring.setAttribute("aria-hidden", "true");
  ring.dataset.completionBurst = "";
  ring.className =
    "pointer-events-none fixed z-40 h-7 w-7 rounded-full border-2 border-success motion-reduce:hidden";
  ring.style.left = `${origin.x}px`;
  ring.style.top = `${origin.y}px`;
  document.body.append(ring);
  const animation = ring.animate(
    [
      { transform: "translate(-50%, -50%) scale(0.75)", opacity: 0.95 },
      { transform: "translate(-50%, -50%) scale(1.7)", opacity: 0 },
    ],
    { duration: 380, easing: "ease-out", fill: "forwards" },
  );
  void animation.finished.finally(() => ring.remove()).catch(() => {});
}
