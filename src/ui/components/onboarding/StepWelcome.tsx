import { Sparkles } from "lucide-react";

export function StepWelcome() {
  return (
    <div className="flex flex-col items-center text-center">
      <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-accent-action/10 min-[240px]:mb-6 min-[240px]:h-[72px] min-[240px]:w-[72px]">
        <Sparkles className="h-7 w-7 text-accent-foreground min-[240px]:h-9 min-[240px]:w-9" />
      </div>
      <h2
        tabIndex={-1}
        data-onboarding-step-focus
        className="text-xl font-bold text-on-surface font-[Plus_Jakarta_Sans,sans-serif] min-[240px]:text-2xl"
      >
        Welcome to Junban
      </h2>
      <p className="text-[15px] text-on-surface-muted mt-2 max-w-xs">
        Your task manager. Simple, smart, yours.
      </p>
    </div>
  );
}
