import { useState, useCallback, useEffect, useLayoutEffect, useRef } from "react";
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
import { useFocusTrap } from "../hooks/useFocusTrap.js";

export function OnboardingModal({
  open,
  onComplete,
  onRequestOpenSettings,
  onRequestOpenServerConnectionSettings,
  onRequestOpenCompleteBackupRestore,
  onInertRemoved,
}: OnboardingModalProps) {
  const [step, setStep] = useState(0);
  const [selectedTheme, setSelectedTheme] = useState<ThemeId>("light");
  const [selectedAccent, setSelectedAccent] = useState("#3b82f6");
  const [selectedPreset, setSelectedPreset] = useState<Preset>("minimal");
  const [wantsAI, setWantsAI] = useState(false);
  const [finishStatus, setFinishStatus] = useState<"idle" | "saving" | "error">("idle");
  const mountedRef = useRef(false);
  const openRef = useRef(false);
  const returnFocusTargetRef = useRef<HTMLElement | null>(null);
  const finishAttemptRef = useRef(0);
  const finishInFlightRef = useRef(false);
  const backdropRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  if (open && !openRef.current) {
    returnFocusTargetRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }
  openRef.current = open;
  const { hydrationStatus, updateSetting } = useGeneralSettings();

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

  useEffect(() => {
    if (!open) return;
    const backdrop = backdropRef.current;
    const parent = backdrop?.parentElement;
    if (!backdrop || !parent) return;

    const previousBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const backgroundElements = Array.from(parent.children).filter(
      (element): element is HTMLElement => element instanceof HTMLElement && element !== backdrop,
    );
    const previousState = backgroundElements.map((element) => ({
      element,
      inert: element.inert === true,
      ariaHidden: element.getAttribute("aria-hidden"),
    }));

    for (const { element } of previousState) {
      element.inert = true;
      element.setAttribute("aria-hidden", "true");
    }

    return () => {
      document.body.style.overflow = previousBodyOverflow;
      for (const { element, inert, ariaHidden } of previousState) {
        element.inert = inert;
        if (ariaHidden === null) element.removeAttribute("aria-hidden");
        else element.setAttribute("aria-hidden", ariaHidden);
      }
      onInertRemoved?.();

      const returnTarget = returnFocusTargetRef.current;
      if (
        returnTarget?.isConnected &&
        !returnTarget.matches(":disabled") &&
        !returnTarget.closest('[hidden], [aria-hidden="true"], [inert]')
      ) {
        const style = window.getComputedStyle(returnTarget);
        if (style.display !== "none" && style.visibility !== "hidden") {
          returnTarget.focus({ preventScroll: true });
        }
      }
    };
  }, [onInertRemoved, open]);

  // The explicit target survives cleanup ordering differences while the
  // isolation effect makes the opener available before its final handoff.
  useFocusTrap(dialogRef, open, returnFocusTargetRef.current);

  useLayoutEffect(() => {
    if (!open) return;
    dialogRef.current
      ?.querySelector<HTMLElement>("[data-onboarding-step-focus]")
      ?.focus({ preventScroll: true });
  }, [open, step]);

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
    <div
      ref={backdropRef}
      className="fixed inset-0 z-50 flex h-[100dvh] min-h-0 items-center justify-center overflow-y-auto bg-black/40 p-2 backdrop-blur-sm min-[320px]:p-4"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="onboarding-dialog-title"
        className="my-auto max-h-[calc(100dvh-1rem)] w-full min-w-0 max-w-lg overflow-x-hidden overflow-y-auto overscroll-contain rounded-[20px] border border-border bg-surface px-3 py-3 shadow-2xl animate-scale-fade-in min-[240px]:px-5 min-[240px]:py-5 sm:px-9 sm:py-8"
      >
        <h1 id="onboarding-dialog-title" className="sr-only">
          Set up Junban
        </h1>
        {/* Progress dots */}
        <div className="mb-4 flex justify-center gap-2 sm:mb-8">
          {Array.from({ length: TOTAL_STEPS }, (_, i) => (
            <div
              key={i}
              className={`h-1.5 rounded-full transition-[width,background-color] ${
                i === step ? "w-6 bg-accent-action" : "w-1.5 bg-surface-tertiary"
              }`}
            />
          ))}
        </div>

        {/* Step content */}
        {step === 0 && <StepWelcome />}
        {step === 0 && hydrationStatus === "error" && onRequestOpenServerConnectionSettings && (
          <div className="mt-4 flex justify-center">
            <button
              type="button"
              onClick={onRequestOpenServerConnectionSettings}
              className="rounded-lg border border-border px-3 py-2 text-sm font-medium text-on-surface-secondary transition-colors hover:bg-surface-secondary hover:text-on-surface"
            >
              Open Server Connection settings
            </button>
          </div>
        )}
        {step === 0 && onRequestOpenCompleteBackupRestore && (
          <div className="mt-4 flex justify-center">
            <button
              type="button"
              onClick={onRequestOpenCompleteBackupRestore}
              className="rounded-lg border border-border px-3 py-2 text-sm font-medium text-on-surface-secondary transition-colors hover:bg-surface-secondary hover:text-on-surface"
            >
              Restore complete backup
            </button>
          </div>
        )}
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
          <div className="mt-4 flex flex-col items-center gap-2 text-center">
            <p role="alert" className="text-sm text-error">
              Some setup changes could not be saved. Check your connection, then retry setup.
            </p>
            {onRequestOpenServerConnectionSettings && (
              <button
                type="button"
                onClick={onRequestOpenServerConnectionSettings}
                className="rounded-lg border border-border px-3 py-2 text-sm font-medium text-on-surface-secondary transition-colors hover:bg-surface-secondary hover:text-on-surface"
              >
                Open Server Connection settings
              </button>
            )}
          </div>
        )}

        {/* Actions — Step 0: centered button, Steps 1-2: Back/Next, Step 3: own buttons, Step 4: centered finish */}
        <div className="mt-4 flex min-w-0 items-center justify-between gap-2 sm:mt-8">
          {step === 0 && (
            <>
              <div />
              <button
                onClick={handleNext}
                data-autofocus
                className="max-w-full px-4 py-2.5 text-sm font-semibold bg-accent-action text-on-accent-action rounded-xl hover:bg-accent-action-hover transition-colors min-[240px]:px-8"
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
                className="max-w-full px-4 py-2.5 text-[15px] font-semibold bg-accent-action text-on-accent-action rounded-xl hover:bg-accent-action-hover transition-colors disabled:opacity-60 min-[240px]:px-8"
              >
                {finishStatus === "saving"
                  ? "Saving setup…"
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
