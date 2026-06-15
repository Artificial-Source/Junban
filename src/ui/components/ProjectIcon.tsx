import {
  Briefcase,
  Calendar,
  Folder,
  Heart,
  Home,
  Rocket,
  Star,
  Users,
  Zap,
  type LucideIcon,
} from "lucide-react";

const PROJECT_ICON_MAP: Record<string, LucideIcon> = {
  briefcase: Briefcase,
  business: Briefcase,
  calendar: Calendar,
  folder: Folder,
  heart: Heart,
  home: Home,
  personal: Home,
  rocket: Rocket,
  star: Star,
  team: Users,
  users: Users,
  work: Briefcase,
  zap: Zap,
};

interface ProjectIconProps {
  icon: string | null;
  color: string;
  size?: number;
  className?: string;
  iconClassName?: string;
  textClassName?: string;
  fallbackClassName?: string;
}

function cx(...classes: Array<string | undefined>) {
  return classes.filter(Boolean).join(" ");
}

export function ProjectIcon({
  icon,
  color,
  size = 16,
  className,
  iconClassName = "h-4 w-4",
  textClassName = "text-base leading-none",
  fallbackClassName = "h-2.5 w-2.5 rounded-full",
}: ProjectIconProps) {
  const trimmed = icon?.trim();

  if (trimmed) {
    const Icon = PROJECT_ICON_MAP[trimmed.toLowerCase()];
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

  return (
    <span
      aria-hidden="true"
      className={cx("shrink-0", fallbackClassName, className)}
      style={{ backgroundColor: color }}
    />
  );
}
