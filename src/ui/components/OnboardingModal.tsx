import { useState, useCallback, useEffect, useRef } from "react";
import { themeManager } from "../themes/manager.js";
import { useGeneralSettings, type GeneralSettings } from "../context/SettingsContext.js";
import { approvePluginPermissions } from "../api/plugins.js";
import { setAppSetting } from "../api/settings.js";
import { recordDiagnostic } from "../../utils/diagnostics.js";
import { DIRECT_PLUGIN_POLICIES } from "../../plugins/builtin/registry.js";
import { PRESETS, PRESET_BUILTIN_PLUGINS, TOTAL_STEPS } from "./onboarding/constants.js";
import { StepWelcome } from "./onboarding/StepWelcome.js";
import { StepTheme } from "./onboarding/StepTheme.js";
import { StepPreset } from "./onboarding/StepPreset.js";
import { StepAI } from "./onboarding/StepAI.js";
import { StepReady } from "./onboarding/StepReady.js";
import type { OnboardingModalProps, ThemeId, Preset } from "./onboarding/types.js";

export function OnboardingModal({ open, onComplete, onRequestOpenSettings }: OnboardingModalProps) {
  const [step, setStep] = useState(0);
  const [selectedTheme, setSelectedTheme] = useState<ThemeId>("light");
  const [selectedAccent, setSelectedAccent] = useState("#3b82f6");
  const [selectedPreset, setSelectedPreset] = useState<Preset>("minimal");
  const [wantsAI, setWantsAI] = useState(false);
  const [finishStatus, setFinishStatus] = useState<"idle" | "saving" | "error">("idle");
  const mountedRef = useRef(false);
  const openRef = useRef(open);
  const finishAttemptRef = useRef(0);
  const finishInFlightRef = useRef(false);

  openRef.current = open;
  const { updateSetting } = useGeneralSettings();

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      finishAttemptRef.current += 1;
    };
  }, []);

  useEffect(() => {
    if (!open) {
      finishAttemptRef.current += 1;
      finishInFlightRef.current = false;
      setFinishStatus("idle");
    }
  }, [open]);

  const handleNext = useCallback(() => {
    if (step < TOTAL_STEPS - 1) {
      setStep((s) => s + 1);
    }
  }, [step]);

  const handleBack = useCallback(() => {
    if (step > 0) setStep((s) => s - 1);
  }, [step]);

  const handleThemeSelect = useCallback((themeId: ThemeId) => {
    setSelectedTheme(themeId);
    themeManager.setTheme(themeId);
  }, []);

  const handleAccentSelect = useCallback(
    (color: string) => {
      setSelectedAccent(color);
      void updateSetting("accent_color", color);
    },
    [updateSetting],
  );

  const handleFinish = useCallback(async () => {
    if (finishInFlightRef.current) return;
    finishInFlightRef.current = true;
    const attempt = ++finishAttemptRef.current;
    const isActive = () =>
      mountedRef.current && openRef.current && finishAttemptRef.current === attempt;
    setFinishStatus("saving");

    try {
      const preset = PRESETS[selectedPreset];
      const settingWrites = Object.entries(preset).map(([key, value]) =>
        updateSetting(
          key as keyof GeneralSettings,
          value as GeneralSettings[keyof GeneralSettings],
        ),
      );
      settingWrites.push(updateSetting("accent_color", selectedAccent));

      themeManager.setTheme(selectedTheme);
      const pluginIds = PRESET_BUILTIN_PLUGINS[selectedPreset];
      const [settingResults, approvalResults] = await Promise.all([
        Promise.allSettled(settingWrites),
        Promise.allSettled(
          pluginIds.map((pluginId) =>
            approvePluginPermissions(pluginId, DIRECT_PLUGIN_POLICIES[pluginId].permissions),
          ),
        ),
      ]);
      if (!isActive()) return;

      const settingFailed = settingResults.some(
        (result) => result.status === "rejected" || !result.value.ok,
      );
      const approvalFailed = approvalResults.some((result) => result.status === "rejected");
      if (settingFailed || approvalFailed) {
        recordDiagnostic(
          "onboarding",
          "Setup changes were not fully persisted; completion remains pending",
          { settingFailed, approvalFailed },
          "warn",
        );
        setFinishStatus("error");
        return;
      }

      try {
        await setAppSetting("onboarding_completed", "true");
      } catch {
        if (!isActive()) return;
        recordDiagnostic(
          "onboarding",
          "The onboarding completion marker could not be persisted",
          undefined,
          "warn",
        );
        setFinishStatus("error");
        return;
      }
      if (!isActive()) return;

      onComplete();
      if (wantsAI) onRequestOpenSettings?.("ai");
    } finally {
      if (finishAttemptRef.current === attempt) finishInFlightRef.current = false;
    }
  }, [
    selectedPreset,
    selectedTheme,
    selectedAccent,
    wantsAI,
    updateSetting,
    onComplete,
    onRequestOpenSettings,
  ]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm">
      <div className="w-full max-w-lg mx-4 bg-surface rounded-[20px] shadow-2xl border border-border animate-scale-fade-in px-9 py-8">
        {/* Progress dots */}
        <div className="flex justify-center gap-2 mb-8">
          {Array.from({ length: TOTAL_STEPS }, (_, i) => (
            <div
              key={i}
              className={`h-1.5 rounded-full transition-all ${
                i === step ? "w-6 bg-accent-action" : "w-1.5 bg-surface-tertiary"
              }`}
            />
          ))}
        </div>

        {/* Step content */}
        {step === 0 && <StepWelcome />}
        {step === 1 && (
          <StepTheme
            selectedTheme={selectedTheme}
            selectedAccent={selectedAccent}
            onThemeSelect={handleThemeSelect}
            onAccentSelect={handleAccentSelect}
          />
        )}
        {step === 2 && (
          <StepPreset selectedPreset={selectedPreset} onPresetSelect={setSelectedPreset} />
        )}
        {step === 3 && <StepAI onSetWantsAI={setWantsAI} onNext={handleNext} />}
        {step === 4 && <StepReady />}
        {step === 4 && finishStatus === "error" && (
          <p role="alert" className="mt-4 text-center text-sm text-error">
            Some setup changes could not be saved. Check your connection, then retry setup.
          </p>
        )}

        {/* Actions — Step 0: centered button, Steps 1-2: Back/Next, Step 3: own buttons, Step 4: centered finish */}
        <div className="flex justify-between items-center mt-8">
          {step === 0 && (
            <>
              <div />
              <button
                onClick={handleNext}
                className="px-8 py-2.5 text-sm font-semibold bg-accent-action text-on-accent-action rounded-xl hover:bg-accent-action-hover transition-colors"
              >
                Get Started
              </button>
              <div />
            </>
          )}
          {(step === 1 || step === 2) && (
            <>
              <button
                onClick={handleBack}
                className="px-4 py-2 text-sm text-on-surface-muted hover:text-on-surface transition-colors"
              >
                Back
              </button>
              <button
                onClick={handleNext}
                className="px-6 py-2.5 text-sm font-semibold bg-accent-action text-on-accent-action rounded-[10px] hover:bg-accent-action-hover transition-colors"
              >
                Next
              </button>
            </>
          )}
          {/* Step 3 has its own buttons inside StepAI */}
          {step === 3 && (
            <>
              <button
                onClick={handleBack}
                className="px-4 py-2 text-sm text-on-surface-muted hover:text-on-surface transition-colors"
              >
                Back
              </button>
              <div />
            </>
          )}
          {step === 4 && (
            <>
              <div />
              <button
                onClick={() => void handleFinish()}
                disabled={finishStatus === "saving"}
                className="px-8 py-2.5 text-[15px] font-semibold bg-accent-action text-on-accent-action rounded-xl hover:bg-accent-action-hover transition-colors disabled:opacity-60"
              >
                {finishStatus === "saving"
                  ? "Saving setup..."
                  : finishStatus === "error"
                    ? "Retry setup"
                    : "Start using Junban"}
              </button>
              <div />
            </>
          )}
        </div>
      </div>
    </div>
  );
}
