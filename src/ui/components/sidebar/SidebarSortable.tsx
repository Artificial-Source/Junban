import { type CSSProperties, type ReactNode } from "react";
import { GripVertical } from "lucide-react";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { SidebarDragHandleProps } from "./SidebarPrimitives.js";

export function SortableNavItem({
  id,
  label,
  children,
}: {
  id: string;
  label: string;
  children: ReactNode;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id });

  const style: CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      data-nav-id={id}
      role="presentation"
      className="group/nav-sort flex items-center gap-0.5"
    >
      <button
        type="button"
        {...attributes}
        {...listeners}
        ref={setActivatorNodeRef}
        aria-label={`Reorder ${label}`}
        className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-on-surface-muted opacity-40 transition-opacity hover:bg-surface-tertiary hover:text-on-surface-secondary group-hover/nav-sort:opacity-100 focus:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-action"
      >
        <GripVertical size={14} />
      </button>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

export function SortableSection({
  id,
  children,
}: {
  id: string;
  children: (dragHandleProps: SidebarDragHandleProps) => ReactNode;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id });

  const style: CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
  };

  return (
    <div ref={setNodeRef} style={style} role="presentation" data-section-id={id}>
      {children({ ...attributes, ...listeners, ref: setActivatorNodeRef })}
    </div>
  );
}
