import {
  BarChart3,
  CalendarDays,
  CheckCircle2,
  Columns3,
  Compass,
  Lightbulb,
  List,
  Play,
  Puzzle,
  Target,
  Timer,
  XCircle,
  Zap,
  type LucideIcon,
} from "lucide-react";

const PLUGIN_ICON_MAP: Record<string, LucideIcon> = {
  "bar-chart": BarChart3,
  "bar-chart-3": BarChart3,
  calendar: CalendarDays,
  "calendar-days": CalendarDays,
  "check-circle": CheckCircle2,
  "check-circle-2": CheckCircle2,
  columns: Columns3,
  compass: Compass,
  lightbulb: Lightbulb,
  list: List,
  play: Play,
  puzzle: Puzzle,
  target: Target,
  timer: Timer,
  "x-circle": XCircle,
  zap: Zap,
};

interface PluginIconProps {
  icon?: string | null;
  size?: number;
  className?: string;
  iconClassName?: string;
  textClassName?: string;
  fallback?: string;
}

function cx(...classes: Array<string | undefined>) {
  return classes.filter(Boolean).join(" ");
}

export function PluginIcon({
  icon,
  size = 18,
  className,
  iconClassName,
  textClassName = "text-lg leading-none",
  fallback = "puzzle",
}: PluginIconProps) {
  const trimmed = icon?.trim();

  if (trimmed) {
    const Icon = PLUGIN_ICON_MAP[trimmed.toLowerCase()];
    if (Icon) {
      return (
        <Icon aria-hidden="true" size={size} className={cx("shrink-0", iconClassName, className)} />
      );
    }

    return (
      <span aria-hidden="true" className={cx("shrink-0", textClassName, className)}>
        {trimmed}
      </span>
    );
  }

  const FallbackIcon = PLUGIN_ICON_MAP[fallback.trim().toLowerCase()];
  if (!FallbackIcon) return null;

  return (
    <FallbackIcon
      aria-hidden="true"
      size={size}
      className={cx("shrink-0", iconClassName, className)}
    />
  );
}
