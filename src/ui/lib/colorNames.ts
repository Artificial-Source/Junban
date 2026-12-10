/**
 * Spoken names for the fixed colour swatches, so pickers do not read out hex codes.
 * Keys are lowercase `#rrggbb`; unknown colours fall back to their hex value.
 */
const COLOR_NAMES: Record<string, string> = {
  // Settings accent swatches
  "#b8255f": "Berry red",
  "#db4035": "Red",
  "#ff9933": "Orange",
  "#fad000": "Yellow",
  "#afb83b": "Olive green",
  "#7ecc49": "Lime green",
  "#299438": "Green",
  "#6accbc": "Mint green",
  "#158fad": "Teal",
  "#14aaf5": "Sky blue",
  "#3b82f6": "Blue",
  "#4073ff": "Royal blue",
  "#884dff": "Grape",
  "#af38eb": "Violet",
  "#eb96eb": "Lavender",
  "#e05194": "Magenta",
  "#ff8d85": "Salmon",
  "#808080": "Charcoal",
  "#b8b8a8": "Grey",
  "#ccac93": "Taupe",
  // Workspace setup and timeblocking colours
  "#8b5cf6": "Purple",
  "#ec4899": "Pink",
  "#f59e0b": "Amber",
  "#10b981": "Emerald",
  "#ef4444": "Bright red",
  "#f97316": "Tangerine",
  "#06b6d4": "Cyan",
  "#6366f1": "Indigo",
  "#eab308": "Mustard",
  "#22c55e": "Leaf green",
  "#14b8a6": "Jade",
  // Project colours
  "#8a2be2": "Blue violet",
  "#dc3545": "Crimson",
  "#e6a817": "Gold",
  "#28a745": "Forest green",
  "#17a2b8": "Turquoise",
  "#fd7e14": "Pumpkin",
  "#6f42c1": "Deep purple",
  "#20c997": "Sea green",
  "#0d6efd": "Cobalt",
  "#d63384": "Rose",
};

export function colorName(hex: string): string {
  return COLOR_NAMES[hex.toLowerCase()] ?? hex;
}
