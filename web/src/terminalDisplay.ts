export type DisplayMode = "automatic" | "preset" | "custom";
export type DisplayPreset = "compact" | "balanced" | "dense" | "very-dense";
export type AspectPreset = "auto" | "16:9" | "16:10" | "4:3" | "3:2" | "portrait" | "landscape" | "custom";

export type TerminalDisplayPreferences = {
  mode: DisplayMode;
  preset: DisplayPreset;
  aspect: AspectPreset;
  targetCols: number;
  targetRows: number;
  fontSize: number;
  functionKeys: boolean;
};

export type TerminalSize = {
  cols: number;
  rows: number;
  fontSize: number;
};

export const MIN_TERMINAL_FONT_SIZE = 7;
export const MAX_TERMINAL_FONT_SIZE = 20;
export const DEFAULT_TERMINAL_FONT_SIZE = 14;

export const GRID_PRESETS = [
  { id: "80x24", label: "80 × 24", cols: 80, rows: 24 },
  { id: "100x30", label: "100 × 30", cols: 100, rows: 30 },
  { id: "120x36", label: "120 × 36", cols: 120, rows: 36 },
  { id: "160x45", label: "160 × 45", cols: 160, rows: 45 },
  { id: "200x60", label: "200 × 60", cols: 200, rows: 60 },
] as const;

export const DISPLAY_PRESETS: Record<DisplayPreset, { label: string; cols: number; rows: number; fontSize: number }> = {
  compact: { label: "Compact", cols: 80, rows: 24, fontSize: 17 },
  balanced: { label: "Balanced", cols: 100, rows: 30, fontSize: 14 },
  dense: { label: "Dense", cols: 120, rows: 36, fontSize: 10 },
  "very-dense": { label: "Very dense", cols: 160, rows: 45, fontSize: 8 },
};

export const DEFAULT_TERMINAL_DISPLAY: TerminalDisplayPreferences = {
  mode: "automatic",
  preset: "balanced",
  aspect: "auto",
  targetCols: 100,
  targetRows: 30,
  fontSize: DEFAULT_TERMINAL_FONT_SIZE,
  functionKeys: true,
};

export function clampFontSize(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_TERMINAL_FONT_SIZE;
  return Math.min(MAX_TERMINAL_FONT_SIZE, Math.max(MIN_TERMINAL_FONT_SIZE, Math.round(value)));
}

export function clampGridValue(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(500, Math.max(2, Math.round(value)));
}

function aspectRatio(aspect: AspectPreset, cols: number, rows: number): number | undefined {
  switch (aspect) {
    case "16:9": return 16 / 9;
    case "16:10": return 16 / 10;
    case "4:3": return 4 / 3;
    case "3:2": return 3 / 2;
    case "portrait": return 9 / 16;
    case "landscape": return 16 / 9;
    case "custom": return cols / rows;
    default: return undefined;
  }
}

export function targetGrid(preferences: TerminalDisplayPreferences): { cols: number; rows: number } | undefined {
  if (preferences.mode === "automatic") return undefined;
  const cols = clampGridValue(preferences.targetCols, DEFAULT_TERMINAL_DISPLAY.targetCols);
  const rows = clampGridValue(preferences.targetRows, DEFAULT_TERMINAL_DISPLAY.targetRows);
  const ratio = aspectRatio(preferences.aspect, cols, rows);
  if (!ratio) return { cols, rows };
  const area = cols * rows;
  const targetRows = Math.max(2, Math.round(Math.sqrt(area / ratio)));
  return { cols: Math.max(2, Math.round(targetRows * ratio)), rows: targetRows };
}

export function normalizeTerminalDisplay(value: unknown): TerminalDisplayPreferences {
  if (!value || typeof value !== "object") return DEFAULT_TERMINAL_DISPLAY;
  const candidate = value as Partial<TerminalDisplayPreferences>;
  const mode: DisplayMode = candidate.mode === "preset" || candidate.mode === "custom" ? candidate.mode : "automatic";
  const preset: DisplayPreset = candidate.preset && candidate.preset in DISPLAY_PRESETS ? candidate.preset : DEFAULT_TERMINAL_DISPLAY.preset;
  const aspect: AspectPreset = candidate.aspect && ["auto", "16:9", "16:10", "4:3", "3:2", "portrait", "landscape", "custom"].includes(candidate.aspect) ? candidate.aspect : "auto";
  return {
    mode,
    preset,
    aspect,
    targetCols: clampGridValue(candidate.targetCols ?? DEFAULT_TERMINAL_DISPLAY.targetCols, DEFAULT_TERMINAL_DISPLAY.targetCols),
    targetRows: clampGridValue(candidate.targetRows ?? DEFAULT_TERMINAL_DISPLAY.targetRows, DEFAULT_TERMINAL_DISPLAY.targetRows),
    fontSize: clampFontSize(candidate.fontSize ?? DEFAULT_TERMINAL_DISPLAY.fontSize),
    functionKeys: candidate.functionKeys !== false,
  };
}
