import { KeyboardCode, type KeyboardCoordinateGetter } from "@dnd-kit/core";

const DIRECTIONAL_KEYS = new Set<string>([
  KeyboardCode.Down,
  KeyboardCode.Right,
  KeyboardCode.Up,
  KeyboardCode.Left,
]);

/**
 * Moves a keyboard-dragged item between plain droppable columns.
 *
 * `sortableKeyboardCoordinates` requires the active item to also be a sortable
 * droppable. Board and Matrix cards deliberately use a separate button-backed
 * draggable and plain column drop targets, so their keyboard sensor needs to
 * target the nearest column directly.
 */
export const columnKeyboardCoordinates: KeyboardCoordinateGetter = (event, { context }) => {
  if (!DIRECTIONAL_KEYS.has(event.code)) return undefined;

  const { collisionRect, droppableContainers, droppableRects } = context;
  if (!collisionRect) return undefined;

  event.preventDefault();
  const activeCenter = {
    x: collisionRect.left + collisionRect.width / 2,
    y: collisionRect.top + collisionRect.height / 2,
  };
  let nearest:
    | {
        distance: number;
        left: number;
        top: number;
        width: number;
        height: number;
      }
    | undefined;

  for (const container of droppableContainers.getEnabled()) {
    if (container.disabled) continue;
    const rect = droppableRects.get(container.id);
    if (!rect) continue;

    const center = {
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
    };
    const isInDirection =
      (event.code === KeyboardCode.Left && center.x < activeCenter.x) ||
      (event.code === KeyboardCode.Right && center.x > activeCenter.x) ||
      (event.code === KeyboardCode.Up && center.y < activeCenter.y) ||
      (event.code === KeyboardCode.Down && center.y > activeCenter.y);
    if (!isInDirection) continue;

    const distance = Math.hypot(center.x - activeCenter.x, center.y - activeCenter.y);
    if (!nearest || distance < nearest.distance) {
      nearest = {
        distance,
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
      };
    }
  }

  if (!nearest) return undefined;
  return {
    x: nearest.left + (nearest.width - collisionRect.width) / 2,
    y: nearest.top + (nearest.height - collisionRect.height) / 2,
  };
};
