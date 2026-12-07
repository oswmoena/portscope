// The palette shared by notes and app boxes. Names match map.rs `COLORS`;
// the actual colors live in styles.css (`.c-<name>`), tuned for both themes.

export const COLORS = ["yellow", "orange", "pink", "purple", "blue", "green", "gray"] as const;
export type Color = (typeof COLORS)[number];

export const COLOR_NAMES: Record<Color, string> = {
  yellow: "Amarillo",
  orange: "Naranja",
  pink: "Rosado",
  purple: "Morado",
  blue: "Azul",
  green: "Verde",
  gray: "Gris",
};

/** For the minimap, which needs real color values. */
export const COLOR_VALUES: Record<Color, string> = {
  yellow: "#e0b100",
  orange: "#ef8a2b",
  pink: "#e0559a",
  purple: "#8b5cf6",
  blue: "#3b82f6",
  green: "#22a55b",
  gray: "#8b93a1",
};
