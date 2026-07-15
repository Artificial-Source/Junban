import { CheckCircle2, Type, Command, Puzzle } from "lucide-react";

export function StepReady() {
  const tips = [
    {
      icon: Type,
      text: 'Type naturally: "buy milk tomorrow p1 #groceries"',
    },
    {
      icon: Command,
      text: "Press Ctrl+K for the command palette",
    },
    {
      icon: Puzzle,
      text: "Explore plugins in Settings for more power",
    },
  ];

  return (
    <div className="flex flex-col items-center text-center">
      <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-500/10 min-[240px]:mb-5 min-[240px]:h-[72px] min-[240px]:w-[72px]">
        <CheckCircle2 className="h-7 w-7 text-emerald-500 min-[240px]:h-9 min-[240px]:w-9" />
      </div>
      <h2
        tabIndex={-1}
        data-onboarding-step-focus
        className="text-xl font-bold text-on-surface font-[Plus_Jakarta_Sans,sans-serif] min-[240px]:text-2xl"
      >
        You&apos;re all set!
      </h2>
      <p className="mb-3 mt-1.5 max-w-xs text-sm leading-relaxed text-on-surface-muted min-[240px]:mb-6">
        Start adding tasks. Discover more features anytime in Settings.
      </p>
      <div className="w-full space-y-2">
        {tips.map((tip) => {
          const Icon = tip.icon;
          return (
            <div
              key={tip.text}
              className="flex min-w-0 items-center gap-2 px-2 py-2.5 rounded-[10px] bg-surface-secondary text-left min-[240px]:gap-2.5 min-[240px]:px-3.5"
            >
              <Icon size={18} className="text-accent-foreground flex-shrink-0" />
              <span className="text-xs text-on-surface-secondary">{tip.text}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
