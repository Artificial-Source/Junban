import { PRESET_OPTIONS } from "./constants.js";
import type { Preset } from "./types.js";

export function StepPreset({
  selectedPreset,
  onPresetSelect,
}: {
  selectedPreset: Preset;
  onPresetSelect: (preset: Preset) => void;
}) {
  return (
    <div>
      <h2
        tabIndex={-1}
        data-onboarding-step-focus
        className="text-xl font-bold text-on-surface text-center font-[Plus_Jakarta_Sans,sans-serif] min-[240px]:text-[22px]"
      >
        How much do you want to see?
      </h2>
      <p className="mb-3 mt-1 text-center text-sm text-on-surface-muted min-[240px]:mb-6">
        Start simple. You can always add more later in Settings.
      </p>
      <div className="space-y-3">
        {PRESET_OPTIONS.map((option) => {
          const Icon = option.icon;
          const isSelected = selectedPreset === option.key;
          return (
            <button
              key={option.key}
              onClick={() => onPresetSelect(option.key)}
              aria-pressed={isSelected}
              className={`flex w-full min-w-0 items-center gap-2 rounded-[14px] border-2 px-2 py-3 text-left transition-[border-color,transform] hover:scale-[1.01] min-[240px]:gap-3.5 min-[240px]:px-4 min-[240px]:py-4 ${
                isSelected
                  ? "border-accent-action"
                  : "border-border hover:border-on-surface-muted/30"
              }`}
            >
              {/* Radio dot */}
              <div
                className={`w-5 h-5 rounded-full flex items-center justify-center flex-shrink-0 transition-colors ${
                  isSelected
                    ? "border-[6px] border-accent-action bg-white"
                    : "border-2 border-on-surface-muted/30 bg-white"
                }`}
              />

              <div className="flex-1 min-w-0">
                <p className="text-[15px] font-semibold text-on-surface">{option.label}</p>
                <p className="text-[13px] text-on-surface-muted mt-0.5">{option.description}</p>
              </div>

              <Icon
                size={20}
                className={`flex-shrink-0 ${isSelected ? "text-accent-foreground" : "text-on-surface-muted"}`}
              />
            </button>
          );
        })}
      </div>
    </div>
  );
}
