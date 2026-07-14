import { Check } from "lucide-react";
import { ACCENT_COLORS, THEME_OPTIONS } from "./constants.js";
import type { ThemeId } from "./types.js";

export function StepTheme({
  selectedTheme,
  selectedAccent,
  onThemeSelect,
  onAccentSelect,
}: {
  selectedTheme: ThemeId;
  selectedAccent: string;
  onThemeSelect: (id: ThemeId) => void;
  onAccentSelect: (color: string) => void;
}) {
  return (
    <div>
      <h2 className="text-[22px] font-bold text-on-surface text-center font-[Plus_Jakarta_Sans,sans-serif]">
        Pick your look
      </h2>
      <p className="text-sm text-on-surface-muted text-center mt-1 mb-6">
        Choose a theme and accent color
      </p>

      {/* Theme cards */}
      <div className="flex gap-3 justify-center mb-5">
        {THEME_OPTIONS.map((theme) => {
          const Icon = theme.icon;
          const isSelected = selectedTheme === theme.id;
          return (
            <button
              key={theme.id}
              onClick={() => onThemeSelect(theme.id)}
              className={`w-[130px] rounded-2xl border-2 p-3 flex flex-col items-center justify-center gap-2 transition-all hover:scale-[1.02] ${theme.cardBg} ${
                isSelected
                  ? "border-accent-action shadow-md"
                  : "border-transparent hover:border-on-surface-muted/20"
              }`}
            >
              <Icon size={28} className={theme.iconColor} />
              <span className={`text-sm font-semibold ${theme.labelColor}`}>{theme.label}</span>
              {/* Mini mock with 3 bars */}
              <div className={`w-[90px] ${theme.mockBg} rounded-lg p-1.5 flex flex-col gap-1`}>
                <div className={`${theme.barColor} rounded-sm h-1.5 w-full`} />
                <div className={`${theme.barColor} rounded-sm h-1.5 w-[65%]`} />
                <div className={`${theme.accentBar} rounded-sm h-1.5 w-[45%]`} />
              </div>
            </button>
          );
        })}
      </div>

      {/* Accent color picker */}
      <div>
        <p className="text-[13px] font-medium text-on-surface-muted mb-2.5">Accent color</p>
        <div className="flex items-center gap-2.5 flex-wrap">
          {ACCENT_COLORS.map((color) => (
            <button
              key={color}
              type="button"
              onClick={() => onAccentSelect(color)}
              aria-label={`Accent color ${color}`}
              aria-pressed={selectedAccent === color}
              className={`relative flex items-center justify-center rounded-full transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-surface ${
                selectedAccent === color
                  ? "h-8 w-8 ring-2 ring-on-surface ring-offset-2 ring-offset-surface"
                  : "h-7 w-7 hover:scale-110"
              }`}
            >
              <span
                aria-hidden="true"
                className="absolute inset-0 rounded-full border border-on-surface/30"
                style={{ backgroundColor: color }}
              />
              {selectedAccent === color && (
                <span
                  aria-hidden="true"
                  className="relative flex h-4 w-4 items-center justify-center rounded-full bg-surface text-on-surface shadow-sm"
                >
                  <Check size={11} />
                </span>
              )}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
