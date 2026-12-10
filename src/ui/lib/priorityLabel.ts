/**
 * Spoken priority for task controls. Rows show priority only as colour, so
 * screen-reader names carry it as text instead.
 */
export function prioritySuffix(priority: number | null | undefined): string {
  return priority ? `, priority ${priority}` : "";
}
