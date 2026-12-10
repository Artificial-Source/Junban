/**
 * Shared on/off switch chrome. The off track keeps a 3:1 outline and the knob
 * contrasts with its track in every theme; forced colors keep the theme's
 * system-colour mapping so the on state still fills with Highlight.
 */
export function switchTrackClass(enabled: boolean): string {
  return `relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors forced-color-adjust-none ${
    enabled
      ? "border-accent-action bg-accent-action"
      : "border-on-surface-muted/80 bg-surface-tertiary"
  }`;
}

export function switchKnobClass(enabled: boolean): string {
  return `inline-block size-3.5 rounded-full transition-transform ${
    enabled
      ? "translate-x-4.5 bg-on-accent-action forced-colors:bg-[HighlightText]"
      : "translate-x-0.5 bg-on-surface-muted"
  }`;
}
