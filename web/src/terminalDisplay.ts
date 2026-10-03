export type DisplayMode = "automatic" | "preset" | "custom";
export type DisplayPreset = "compact" | "balanced" | "dense" | "very-dense";
export type AspectPreset = "auto" | "16:9" | "16:10" | "4:3" | "3:2" | "21:9" | "portrait" | "landscape" | "custom";
export type VirtualResolutionPreset = "auto" | "960x540" | "1280x720" | "1366x768" | "1600x900" | "1920x1080" | "1920x1200" | "2560x1440" | "custom";

export type TerminalDisplayPreferences = {
  mode: DisplayMode;
  preset: DisplayPreset;
  aspect: AspectPreset;
  targetCols: number;
  targetRows: number;
  fontSize: number;
  functionKeys: boolean;
  virtualResolution: VirtualResolutionPreset;
  virtualWidth: number;
  virtualHeight: number;
  scale: number;
  lockAspect: boolean;
  fitToScreen: boolean;
};

export type TerminalSize = {
  cols: number;
  rows: number;
  fontSize: number;
};

export const MIN_TERMINAL_FONT_SIZE = 7;
export const MAX_TERMINAL_FONT_SIZE = 20;
export const DEFAULT_TERMINAL_FONT_SIZE = 14;
export const MIN_DISPLAY_SCALE = 50;
export const MAX_DISPLAY_SCALE = 150;

export const SCALE_PRESETS = [50, 60, 70, 75, 80, 90, 100, 110, 125, 150] as const;

export const VIRTUAL_RESOLUTION_PRESETS = [
  { id: "auto", label: "Auto" },
  { id: "960x540", label: "960 × 540", width: 960, height: 540 },
  { id: "1280x720", label: "1280 × 720", width: 1280, height: 720 },
  { id: "1366x768", label: "1366 × 768", width: 1366, height: 768 },
  { id: "1600x900", label: "1600 × 900", width: 1600, height: 900 },
  { id: "1920x1080", label: "1920 × 1080", width: 1920, height: 1080 },
  { id: "1920x1200", label: "1920 × 1200", width: 1920, height: 1200 },
  { id: "2560x1440", label: "2560 × 1440", width: 2560, height: 1440 },
  { id: "custom", label: "Custom" },
] as const;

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
  virtualResolution: "auto",
  virtualWidth: 1920,
  virtualHeight: 1080,
  scale: 100,
  lockAspect: false,
  fitToScreen: true,
};

export function clampFontSize(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_TERMINAL_FONT_SIZE;
  return Math.min(MAX_TERMINAL_FONT_SIZE, Math.max(MIN_TERMINAL_FONT_SIZE, Math.round(value)));
}

export function clampGridValue(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(500, Math.max(2, Math.round(value)));
}

export function clampVirtualDimension(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(7680, Math.max(320, Math.round(value)));
}

export function clampScale(value: number): number {
  if (!Number.isFinite(value)) return 100;
  return Math.min(MAX_DISPLAY_SCALE, Math.max(MIN_DISPLAY_SCALE, Math.round(value)));
}

function aspectRatio(aspect: AspectPreset, width: number, height: number): number | undefined {
  switch (aspect) {
    case "16:9": return 16 / 9;
    case "16:10": return 16 / 10;
    case "4:3": return 4 / 3;
    case "3:2": return 3 / 2;
    case "21:9": return 21 / 9;
    case "portrait": return 9 / 16;
    case "landscape": return 16 / 9;
    case "custom": return width / height;
    default: return undefined;
  }
}

export function virtualAspectRatio(preferences: Pick<TerminalDisplayPreferences, "aspect" | "virtualWidth" | "virtualHeight">): number {
  const width = clampVirtualDimension(preferences.virtualWidth, DEFAULT_TERMINAL_DISPLAY.virtualWidth);
  const height = clampVirtualDimension(preferences.virtualHeight, DEFAULT_TERMINAL_DISPLAY.virtualHeight);
  return aspectRatio(preferences.aspect, width, height) ?? width / height;
}

export function virtualDimensions(preferences: Pick<TerminalDisplayPreferences, "virtualResolution" | "virtualWidth" | "virtualHeight" | "aspect" | "lockAspect">): { width: number; height: number } | undefined {
  if (preferences.virtualResolution === "auto") return undefined;
  const selected = VIRTUAL_RESOLUTION_PRESETS.find((resolution) => resolution.id === preferences.virtualResolution);
  const selectedWidth = selected && "width" in selected ? selected.width : undefined;
  const selectedHeight = selected && "height" in selected ? selected.height : undefined;
  let width = clampVirtualDimension(selectedWidth ?? preferences.virtualWidth, DEFAULT_TERMINAL_DISPLAY.virtualWidth);
  let height = clampVirtualDimension(selectedHeight ?? preferences.virtualHeight, DEFAULT_TERMINAL_DISPLAY.virtualHeight);
  if (preferences.lockAspect) {
    const ratio = virtualAspectRatio({ ...preferences, virtualWidth: width, virtualHeight: height });
    height = clampVirtualDimension(width / ratio, height);
  }
  return { width, height };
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

export type VirtualDisplayResult = {
  virtual: { width: number; height: number } | undefined;
  targetGrid: { cols: number; rows: number } | undefined;
  fontSize: number;
};

export function deriveVirtualDisplay(preferences: TerminalDisplayPreferences): VirtualDisplayResult {
  const virtual = virtualDimensions(preferences);
  if (!virtual) {
    return {
      virtual: undefined,
      targetGrid: targetGrid(preferences),
      fontSize: clampFontSize(preferences.fontSize * (clampScale(preferences.scale) / 100)),
    };
  }

  const ratio = virtualAspectRatio({ ...preferences, virtualWidth: virtual.width, virtualHeight: virtual.height });
  const terminalRatio = ratio < 1 ? ratio : ratio * (24 / 10);
  const virtualArea = (virtual.width * virtual.height) / (10 * 24);
  const scaleFactor = 100 / clampScale(preferences.scale);
  const targetRows = Math.max(2, Math.round(Math.sqrt(virtualArea / terminalRatio) * scaleFactor));
  const targetCols = Math.max(2, Math.round(targetRows * terminalRatio));
  const resolutionFactor = 1280 / virtual.width;
  const fontSize = clampFontSize(preferences.fontSize * (clampScale(preferences.scale) / 100) * resolutionFactor);
  return { virtual, targetGrid: { cols: targetCols, rows: targetRows }, fontSize };
}

export function normalizeTerminalDisplay(value: unknown): TerminalDisplayPreferences {
  if (!value || typeof value !== "object") return DEFAULT_TERMINAL_DISPLAY;
  const candidate = value as Partial<TerminalDisplayPreferences>;
  const mode: DisplayMode = candidate.mode === "preset" || candidate.mode === "custom" ? candidate.mode : "automatic";
  const preset: DisplayPreset = candidate.preset && candidate.preset in DISPLAY_PRESETS ? candidate.preset : DEFAULT_TERMINAL_DISPLAY.preset;
  const aspect: AspectPreset = candidate.aspect && ["auto", "16:9", "16:10", "4:3", "3:2", "21:9", "portrait", "landscape", "custom"].includes(candidate.aspect) ? candidate.aspect : "auto";
  const virtualResolution: VirtualResolutionPreset = candidate.virtualResolution && VIRTUAL_RESOLUTION_PRESETS.some((resolution) => resolution.id === candidate.virtualResolution) ? candidate.virtualResolution : DEFAULT_TERMINAL_DISPLAY.virtualResolution;
  return {
    mode,
    preset,
    aspect,
    targetCols: clampGridValue(candidate.targetCols ?? DEFAULT_TERMINAL_DISPLAY.targetCols, DEFAULT_TERMINAL_DISPLAY.targetCols),
    targetRows: clampGridValue(candidate.targetRows ?? DEFAULT_TERMINAL_DISPLAY.targetRows, DEFAULT_TERMINAL_DISPLAY.targetRows),
    fontSize: clampFontSize(candidate.fontSize ?? DEFAULT_TERMINAL_DISPLAY.fontSize),
    functionKeys: candidate.functionKeys !== false,
    virtualResolution,
    virtualWidth: clampVirtualDimension(candidate.virtualWidth ?? DEFAULT_TERMINAL_DISPLAY.virtualWidth, DEFAULT_TERMINAL_DISPLAY.virtualWidth),
    virtualHeight: clampVirtualDimension(candidate.virtualHeight ?? DEFAULT_TERMINAL_DISPLAY.virtualHeight, DEFAULT_TERMINAL_DISPLAY.virtualHeight),
    scale: clampScale(candidate.scale ?? DEFAULT_TERMINAL_DISPLAY.scale),
    lockAspect: candidate.lockAspect === true,
    fitToScreen: candidate.fitToScreen !== false,
  };
}
