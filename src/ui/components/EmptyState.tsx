import type { ReactNode } from "react";

interface EmptyStateProps {
  icon?: ReactNode;
  title: string;
  description?: string;
  compact?: boolean;
}

export function EmptyState({ icon, title, description, compact = false }: EmptyStateProps) {
  return (
    <div
      className={
        compact
          ? "rounded-md border border-dashed border-border p-3"
          : "flex flex-col items-center justify-center py-12 text-center"
      }
    >
      {icon && (
        <div className="mb-3 text-on-surface-muted opacity-50" aria-hidden="true">
          {icon}
        </div>
      )}
      <p className="text-sm font-medium text-on-surface-secondary">{title}</p>
      {description && <p className="mt-1 text-xs text-on-surface-muted">{description}</p>}
    </div>
  );
}
