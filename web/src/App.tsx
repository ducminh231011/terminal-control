import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { configureTerminalTextarea } from "./mobileInput";
import { getVisualViewportMetrics } from "./mobileViewport";
import { copyTextToClipboard, isTerminalCopyShortcut } from "./terminalClipboard";
import { isCtrlBackspace, sendBackwardWordDelete } from "./terminalKeyboard";
import {
  createSelectionAutoScroller,
  getSelectionEdgeScrollAmount,
  shouldFollowTerminalOutput,
  transitionSelectionInteraction,
  type SelectionInteractionState,
} from "./terminalSelection";
import {
  DEFAULT_TERMINAL_DISPLAY,
  DISPLAY_PRESETS,
  GRID_PRESETS,
  MAX_TERMINAL_FONT_SIZE,
  MIN_TERMINAL_FONT_SIZE,
  SCALE_PRESETS,
  VIRTUAL_RESOLUTION_PRESETS,
  clampFontSize,
  clampGridValue,
  clampScale,
  clampVirtualDimension,
  deriveVirtualDisplay,
  normalizeTerminalDisplay,
  targetGrid,
  virtualAspectRatio,
  type AspectPreset,
  type DisplayMode,
  type DisplayPreset,
  type TerminalDisplayPreferences,
  type TerminalSize,
  type VirtualResolutionPreset,
} from "./terminalDisplay";

type Session = {
  id: string;
  name: string;
  tmux_session: string;
  cwd: string;
  shell: string;
  created_at: string;
  status: string;
  local_window_open: boolean;
  managed: boolean;
  tmux_socket?: string;
};

type LocalTerminal = {
  id: string;
  tty: string;
  title: string;
  app_id: string;
  emulator: string;
  command: string;
  shell: string;
  cwd: string;
  pid: number;
  window_id?: number;
  focused: boolean;
  attachable: boolean;
};

const appBase = location.pathname === "/terminal" || location.pathname.startsWith("/terminal/") ? "/terminal" : "";
const appUrl = (url: string) => `${appBase}${url}`;

type ApiError = Error & { code?: string };

const api = async <T,>(url: string, init?: RequestInit): Promise<T> => {
  const response = await fetch(appUrl(url), {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: string } | null;
    const error = new Error(body?.error ?? `Request failed (${response.status})`) as ApiError;
    error.code = (body as { code?: string } | null)?.code;
    throw error;
  }
  return response.json() as Promise<T>;
};

function encode(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
  return btoa(binary);
}

function decode(value: string): string {
  const binary = atob(value);
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function storedBoolean(key: string, defaultValue: boolean): boolean {
  const value = localStorage.getItem(key);
  return value === null ? defaultValue : value === "true";
}

const FUNCTION_KEYS = [
  ["F1", "\x1bOP"], ["F2", "\x1bOQ"], ["F3", "\x1bOR"], ["F4", "\x1bOS"],
  ["F5", "\x1b[15~"], ["F6", "\x1b[17~"], ["F7", "\x1b[18~"], ["F8", "\x1b[19~"],
  ["F9", "\x1b[20~"], ["F10", "\x1b[21~"], ["F11", "\x1b[23~"], ["F12", "\x1b[24~"],
] as const;

const DISPLAY_STORAGE_KEY = "controlweb.terminal_display";
const MOBILE_KEYS_STORAGE_KEY = "controlweb.mobile_keys_expanded";

type MobileSheet = "display" | "sessions" | "settings" | "more";
type MobileKeyGroup = "basic" | "function" | "ctrl" | "navigation";
type MobileDensityPreset = "readable" | "balanced" | "desktop" | "dense" | "ultra";

const MOBILE_DENSITY_PRESETS: Array<{ id: MobileDensityPreset; label: string }> = [
  { id: "readable", label: "Readable" },
  { id: "balanced", label: "Balanced" },
  { id: "desktop", label: "Desktop" },
  { id: "dense", label: "Dense" },
  { id: "ultra", label: "Ultra" },
];

function storedDisplayPreferences(): TerminalDisplayPreferences {
  try {
    const stored = localStorage.getItem(DISPLAY_STORAGE_KEY);
    return stored ? normalizeTerminalDisplay(JSON.parse(stored)) : DEFAULT_TERMINAL_DISPLAY;
  } catch {
    return DEFAULT_TERMINAL_DISPLAY;
  }
}

function TerminalDisplaySettings({ preferences, actualSize, onChange, onPreset, onReset }: { preferences: TerminalDisplayPreferences; actualSize: TerminalSize | null; onChange: (update: Partial<TerminalDisplayPreferences>) => void; onPreset: (preset: DisplayPreset) => void; onReset: () => void }) {
  const selectedGrid = `${preferences.targetCols}x${preferences.targetRows}`;
  const virtualDisplay = deriveVirtualDisplay(preferences);
  const selectedScale = SCALE_PRESETS.includes(preferences.scale as typeof SCALE_PRESETS[number]) ? String(preferences.scale) : "custom";
  const updateVirtualWidth = (value: number) => {
    const width = clampVirtualDimension(value, preferences.virtualWidth);
    const ratio = virtualAspectRatio({ ...preferences, virtualWidth: width });
    onChange({ virtualWidth: width, ...(preferences.lockAspect && ratio ? { virtualHeight: clampVirtualDimension(width / ratio, preferences.virtualHeight) } : {}) });
  };
  const updateVirtualHeight = (value: number) => {
    const height = clampVirtualDimension(value, preferences.virtualHeight);
    const ratio = virtualAspectRatio({ ...preferences, virtualHeight: height });
    onChange({ virtualHeight: height, ...(preferences.lockAspect && ratio ? { virtualWidth: clampVirtualDimension(height * ratio, preferences.virtualWidth) } : {}) });
  };
  return <div className="display-settings">
    <h3>Terminal display</h3>
    <label>Mode<select value={preferences.mode} onChange={(event) => onChange({ mode: event.target.value as DisplayMode })}><option value="automatic">Automatic</option><option value="preset">Preset</option><option value="custom">Custom</option></select></label>
    {preferences.mode === "preset" && <label>Density<select value={preferences.preset} onChange={(event) => onPreset(event.target.value as DisplayPreset)}>{Object.entries(DISPLAY_PRESETS).map(([id, preset]) => <option key={id} value={id}>{preset.label}</option>)}</select></label>}
    <label>Target grid<select value={selectedGrid} onChange={(event) => { const selected = GRID_PRESETS.find((grid) => grid.id === event.target.value); if (selected) onChange({ mode: "preset", targetCols: selected.cols, targetRows: selected.rows }); }}><option value={selectedGrid}>{preferences.targetCols} × {preferences.targetRows}</option>{GRID_PRESETS.filter((grid) => grid.id !== selectedGrid).map((grid) => <option key={grid.id} value={grid.id}>{grid.label}</option>)}</select></label>
    <label>Aspect<select value={preferences.aspect} onChange={(event) => onChange({ aspect: event.target.value as AspectPreset })}><option value="auto">Auto</option><option value="16:9">16:9</option><option value="16:10">16:10</option><option value="4:3">4:3</option><option value="3:2">3:2</option><option value="21:9">21:9</option><option value="portrait">Phone portrait</option><option value="landscape">Phone landscape</option><option value="custom">Custom target ratio</option></select></label>
    {preferences.mode === "custom" && <div className="display-grid-inputs"><label>Columns<input type="number" min="2" max="500" value={preferences.targetCols} onChange={(event) => onChange({ targetCols: clampGridValue(Number(event.target.value), preferences.targetCols) })} /></label><label>Rows<input type="number" min="2" max="500" value={preferences.targetRows} onChange={(event) => onChange({ targetRows: clampGridValue(Number(event.target.value), preferences.targetRows) })} /></label></div>}
    <label className="font-size-control">Font size <span>{preferences.fontSize} px</span><input type="range" min={MIN_TERMINAL_FONT_SIZE} max={MAX_TERMINAL_FONT_SIZE} value={preferences.fontSize} onChange={(event) => onChange({ fontSize: clampFontSize(Number(event.target.value)), mode: preferences.mode === "automatic" ? "automatic" : "custom" })} /></label>
    <div className="display-advanced">
      <strong>Virtual display</strong>
      <label>Virtual resolution<select value={preferences.virtualResolution} onChange={(event) => { const virtualResolution = event.target.value as VirtualResolutionPreset; const selected = VIRTUAL_RESOLUTION_PRESETS.find((resolution) => resolution.id === virtualResolution); const hasDimensions = selected && "width" in selected && "height" in selected; onChange({ virtualResolution, ...(hasDimensions ? { virtualWidth: selected.width, virtualHeight: selected.height } : {}) }); }}>{VIRTUAL_RESOLUTION_PRESETS.map((resolution) => <option key={resolution.id} value={resolution.id}>{resolution.label}</option>)}</select></label>
      {preferences.virtualResolution === "custom" && <div className="display-grid-inputs"><label>Virtual width<input type="number" min="320" max="7680" value={preferences.virtualWidth} onChange={(event) => updateVirtualWidth(Number(event.target.value))} /></label><label>Virtual height<input type="number" min="320" max="7680" value={preferences.virtualHeight} onChange={(event) => updateVirtualHeight(Number(event.target.value))} /></label></div>}
      <label>Scale<select value={selectedScale} onChange={(event) => onChange({ scale: event.target.value === "custom" ? clampScale(preferences.scale) : clampScale(Number(event.target.value)) })}>{SCALE_PRESETS.map((scale) => <option key={scale} value={scale}>{scale}%</option>)}<option value="custom">Custom</option></select></label>
      {selectedScale === "custom" && <label className="font-size-control">Custom scale <span>{preferences.scale}%</span><input type="range" min="50" max="150" step="1" value={preferences.scale} onChange={(event) => onChange({ scale: clampScale(Number(event.target.value)) })} /></label>}
      <label className="display-checkbox"><input type="checkbox" checked={preferences.lockAspect} onChange={(event) => { const lockAspect = event.target.checked; const ratio = virtualAspectRatio(preferences); onChange({ lockAspect, ...(lockAspect ? { virtualHeight: clampVirtualDimension(preferences.virtualWidth / ratio, preferences.virtualHeight) } : {}) }); }} /> Lock aspect ratio</label>
      <label className="display-checkbox"><input type="checkbox" checked={preferences.fitToScreen} onChange={(event) => onChange({ fitToScreen: event.target.checked })} /> Fit to screen</label>
    </div>
    <label className="display-checkbox"><input type="checkbox" checked={preferences.functionKeys} onChange={(event) => onChange({ functionKeys: event.target.checked })} /> Function-key row on mobile</label>
    <div className="display-actual"><span>Virtual</span><strong>{virtualDisplay.virtual ? `${virtualDisplay.virtual.width} × ${virtualDisplay.virtual.height}` : "Auto"}</strong><small>{preferences.scale}% · {preferences.aspect}</small></div>
    <div className="display-actual"><span>Actual terminal</span><strong>{actualSize ? `${actualSize.cols} × ${actualSize.rows}` : "—"}</strong><small>{actualSize ? `${actualSize.fontSize} px` : "Waiting for terminal"}</small></div>
    {(actualSize?.fontSize ?? virtualDisplay.fontSize) <= 8 && <div className="muted">Very small text may be difficult to read.</div>}
    <button type="button" className="secondary-button" onClick={onReset}>Reset terminal display</button>
  </div>;
}

function mobileDensityPresetSelected(preferences: TerminalDisplayPreferences, preset: MobileDensityPreset): boolean {
  if (preset === "desktop") return preferences.virtualResolution === "1920x1080" && preferences.scale === 90;
  const displayPreset: DisplayPreset = preset === "readable" ? "compact" : preset === "ultra" ? "very-dense" : preset;
  const resolution = preset === "dense" ? "1920x1200" : preset === "ultra" ? "2560x1440" : "auto";
  const scale = preset === "dense" ? 80 : preset === "ultra" ? 70 : 100;
  return preferences.preset === displayPreset && preferences.virtualResolution === resolution && preferences.scale === scale;
}

function MobileDisplayControls({ preferences, actualSize, onChange, onPreset, onReset, onDone }: { preferences: TerminalDisplayPreferences; actualSize: TerminalSize | null; onChange: (update: Partial<TerminalDisplayPreferences>) => void; onPreset: (preset: MobileDensityPreset) => void; onReset: () => void; onDone: () => void }) {
  const virtualDisplay = deriveVirtualDisplay(preferences);
  const updateVirtualDimension = (key: "virtualWidth" | "virtualHeight", value: number) => {
    const nextValue = clampVirtualDimension(value, preferences[key]);
    const next = { ...preferences, [key]: nextValue };
    const ratio = virtualAspectRatio(next);
    onChange({ [key]: nextValue, ...(preferences.lockAspect ? key === "virtualWidth" ? { virtualHeight: clampVirtualDimension(nextValue / ratio, preferences.virtualHeight) } : { virtualWidth: clampVirtualDimension(nextValue * ratio, preferences.virtualWidth) } : {}) });
  };
  return <div className="mobile-display-controls">
    <section className="quick-density"><div className="section-kicker">Quick presets</div><div className="density-pills">{MOBILE_DENSITY_PRESETS.map((preset) => <button type="button" key={preset.id} className={mobileDensityPresetSelected(preferences, preset.id) ? "selected" : ""} onClick={() => onPreset(preset.id)}>{preset.label}</button>)}</div></section>
    <label className="mobile-control-field"><span>Virtual resolution</span><select value={preferences.virtualResolution} onChange={(event) => { const virtualResolution = event.target.value as VirtualResolutionPreset; const selected = VIRTUAL_RESOLUTION_PRESETS.find((resolution) => resolution.id === virtualResolution); const hasDimensions = selected && "width" in selected && "height" in selected; onChange({ virtualResolution, ...(hasDimensions ? { virtualWidth: selected.width, virtualHeight: selected.height } : {}) }); }}>{VIRTUAL_RESOLUTION_PRESETS.map((resolution) => <option key={resolution.id} value={resolution.id}>{resolution.label}</option>)}</select></label>
    <label className="mobile-control-field"><span>Aspect ratio</span><select value={preferences.aspect} onChange={(event) => onChange({ aspect: event.target.value as AspectPreset })}><option value="auto">Auto</option><option value="16:9">16:9</option><option value="16:10">16:10</option><option value="4:3">4:3</option><option value="3:2">3:2</option><option value="21:9">21:9</option><option value="portrait">Portrait</option><option value="landscape">Landscape</option><option value="custom">Custom</option></select></label>
    <section className="mobile-scale"><div className="scale-heading"><span>Scale</span><strong>{preferences.scale}%</strong></div><div className="scale-row"><button type="button" aria-label="Decrease scale" onClick={() => onChange({ scale: clampScale(preferences.scale - 5) })}>−</button><input aria-label="Terminal scale" type="range" min="50" max="150" value={preferences.scale} onChange={(event) => onChange({ scale: clampScale(Number(event.target.value)) })} /><button type="button" aria-label="Increase scale" onClick={() => onChange({ scale: clampScale(preferences.scale + 5) })}>+</button></div><div className="scale-range"><span>50%</span><span>150%</span></div></section>
    <div className="mobile-display-summary"><div><span>Virtual</span><strong>{virtualDisplay.virtual ? `${virtualDisplay.virtual.width} × ${virtualDisplay.virtual.height}` : "Auto"}</strong></div><div><span>Actual</span><strong>{actualSize ? `${actualSize.cols} × ${actualSize.rows}` : "—"}</strong></div><div><span>Font</span><strong>{actualSize ? `${actualSize.fontSize} px` : "—"}</strong></div></div>
    <div className="mobile-display-toggles"><label><input type="checkbox" checked={preferences.fitToScreen} onChange={(event) => onChange({ fitToScreen: event.target.checked })} /> Fit to screen</label><label><input type="checkbox" checked={preferences.lockAspect} onChange={(event) => { const lockAspect = event.target.checked; const ratio = virtualAspectRatio(preferences); onChange({ lockAspect, ...(lockAspect ? { virtualHeight: clampVirtualDimension(preferences.virtualWidth / ratio, preferences.virtualHeight) } : {}) }); }} /> Lock aspect ratio</label></div>
    <details className="mobile-advanced"><summary>Advanced</summary><div className="mobile-advanced-content"><label className="mobile-control-field"><span>Mode</span><select value={preferences.mode} onChange={(event) => onChange({ mode: event.target.value as DisplayMode })}><option value="automatic">Automatic</option><option value="preset">Preset</option><option value="custom">Custom</option></select></label><div className="display-grid-inputs"><label>Target columns<input type="number" min="2" max="500" value={preferences.targetCols} onChange={(event) => onChange({ targetCols: clampGridValue(Number(event.target.value), preferences.targetCols) })} /></label><label>Target rows<input type="number" min="2" max="500" value={preferences.targetRows} onChange={(event) => onChange({ targetRows: clampGridValue(Number(event.target.value), preferences.targetRows) })} /></label></div><label className="font-size-control">Font size <strong>{preferences.fontSize} px</strong><input type="range" min={MIN_TERMINAL_FONT_SIZE} max={MAX_TERMINAL_FONT_SIZE} value={preferences.fontSize} onChange={(event) => onChange({ fontSize: clampFontSize(Number(event.target.value)), mode: "custom" })} /></label>{preferences.virtualResolution === "custom" && <div className="display-grid-inputs"><label>Virtual width<input type="number" min="320" max="7680" value={preferences.virtualWidth} onChange={(event) => updateVirtualDimension("virtualWidth", Number(event.target.value))} /></label><label>Virtual height<input type="number" min="320" max="7680" value={preferences.virtualHeight} onChange={(event) => updateVirtualDimension("virtualHeight", Number(event.target.value))} /></label></div>}<label className="mobile-control-field"><span>Custom aspect</span><select value={preferences.aspect} onChange={(event) => onChange({ aspect: event.target.value as AspectPreset })}><option value="custom">Use custom ratio</option><option value="auto">Auto</option></select></label><label><input type="checkbox" checked={preferences.functionKeys} onChange={(event) => onChange({ functionKeys: event.target.checked })} /> Show F-key group</label></div></details>
    <div className="mobile-display-actions"><button type="button" className="secondary-button" onClick={onReset}>Reset</button><button type="button" className="new-button" onClick={onDone}>Done</button></div>
  </div>;
}

export function App() {
  const [authenticated, setAuthenticated] = useState<boolean | null>(null);
  const [token, setToken] = useState("");
  const [sessions, setSessions] = useState<Session[]>([]);
  const [localTerminals, setLocalTerminals] = useState<LocalTerminal[]>([]);
  const [selectedId, setSelectedId] = useState(() => localStorage.getItem("controlweb.selected") ?? "");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [dependencyError, setDependencyError] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [mobileSheet, setMobileSheet] = useState<MobileSheet | null>(null);
  const [autoOpenWeb, setAutoOpenWeb] = useState(() => storedBoolean("controlweb.auto_open_web", true));
  const [openLocallyOnCreate, setOpenLocallyOnCreate] = useState(true);
  const [directoryMode, setDirectoryMode] = useState(() => localStorage.getItem("controlweb.directory_mode") ?? "home");
  const [customDirectory, setCustomDirectory] = useState(() => localStorage.getItem("controlweb.custom_directory") ?? "");
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [passwordMessage, setPasswordMessage] = useState("");
  const [displayPreferences, setDisplayPreferences] = useState<TerminalDisplayPreferences>(storedDisplayPreferences);
  const [actualTerminalSize, setActualTerminalSize] = useState<TerminalSize | null>(null);

  useEffect(() => {
    const root = document.documentElement;
    const viewport = window.visualViewport;
    const updateViewport = () => {
      const metrics = getVisualViewportMetrics(viewport, window.innerWidth, window.innerHeight);
      root.style.setProperty("--controlweb-visual-height", `${metrics.height}px`);
      root.style.setProperty("--controlweb-visual-width", `${metrics.width}px`);
      root.style.setProperty("--controlweb-visual-offset-top", `${metrics.offsetTop}px`);
      root.style.setProperty("--controlweb-visual-bottom", `${metrics.bottom}px`);
    };
    updateViewport();
    viewport?.addEventListener("resize", updateViewport);
    viewport?.addEventListener("scroll", updateViewport, { passive: true });
    window.addEventListener("resize", updateViewport);
    window.addEventListener("orientationchange", updateViewport);
    return () => {
      viewport?.removeEventListener("resize", updateViewport);
      viewport?.removeEventListener("scroll", updateViewport);
      window.removeEventListener("resize", updateViewport);
      window.removeEventListener("orientationchange", updateViewport);
      root.style.removeProperty("--controlweb-visual-height");
      root.style.removeProperty("--controlweb-visual-width");
      root.style.removeProperty("--controlweb-visual-offset-top");
      root.style.removeProperty("--controlweb-visual-bottom");
    };
  }, []);

  const refresh = useCallback(async (preferredId?: string) => {
    try {
      const [next, local, preferences] = await Promise.all([
        api<Session[]>("/api/sessions"),
        api<LocalTerminal[]>("/api/local-terminals"),
        api<{ open_locally_on_create: boolean }>("/api/preferences"),
      ]);
      setSessions(next);
      setLocalTerminals(local);
      setOpenLocallyOnCreate(preferences.open_locally_on_create);
      setSelectedId((current) => {
        if (preferredId && next.some((session) => session.id === preferredId)) return preferredId;
        return next.some((session) => session.id === current) ? current : next[0]?.id ?? "";
      });
      setAuthenticated(true);
      setDependencyError("");
      setError("");
    } catch (requestError) {
      const message = requestError instanceof Error ? requestError.message : "Unable to load sessions";
      const code = (requestError as ApiError).code;
      setAuthenticated(message === "Authentication required" ? false : null);
      setDependencyError(code === "tmux_unavailable" ? message : "");
      setError(message);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    if (authenticated === false) return;
    const timer = window.setInterval(() => { void refresh(); }, 4000);
    return () => window.clearInterval(timer);
  }, [authenticated, refresh]);
  useEffect(() => { if (selectedId) localStorage.setItem("controlweb.selected", selectedId); }, [selectedId]);
  useEffect(() => { localStorage.setItem("controlweb.auto_open_web", String(autoOpenWeb)); }, [autoOpenWeb]);
  useEffect(() => { localStorage.setItem("controlweb.directory_mode", directoryMode); }, [directoryMode]);
  useEffect(() => { localStorage.setItem("controlweb.custom_directory", customDirectory); }, [customDirectory]);
  useEffect(() => { localStorage.setItem(DISPLAY_STORAGE_KEY, JSON.stringify(displayPreferences)); }, [displayPreferences]);
  useEffect(() => { setActualTerminalSize(null); }, [selectedId]);

  const updateDisplayPreferences = (update: Partial<TerminalDisplayPreferences>) => {
    setDisplayPreferences((current) => normalizeTerminalDisplay({ ...current, ...update }));
  };

  const selectDisplayPreset = (preset: DisplayPreset) => {
    const selected = DISPLAY_PRESETS[preset];
    updateDisplayPreferences({ mode: "preset", preset, targetCols: selected.cols, targetRows: selected.rows, fontSize: selected.fontSize });
  };

  const selectMobileDensityPreset = (preset: MobileDensityPreset) => {
    const resolutionId = preset === "dense" ? "1920x1200" : preset === "ultra" ? "2560x1440" : "auto";
    const resolution = VIRTUAL_RESOLUTION_PRESETS.find((item) => item.id === resolutionId);
    if (preset === "desktop") {
      const desktopResolution = VIRTUAL_RESOLUTION_PRESETS.find((item) => item.id === "1920x1080");
      updateDisplayPreferences({ mode: "custom", preset: "balanced", aspect: "16:9", targetCols: 120, targetRows: 36, fontSize: 11, virtualResolution: "1920x1080", scale: 90, ...(desktopResolution && "width" in desktopResolution ? { virtualWidth: desktopResolution.width, virtualHeight: desktopResolution.height } : {}) });
      return;
    }
    const displayPreset: DisplayPreset = preset === "readable" ? "compact" : preset === "ultra" ? "very-dense" : preset;
    const selected = DISPLAY_PRESETS[displayPreset];
    updateDisplayPreferences({ mode: "preset", preset: displayPreset, aspect: "auto", targetCols: selected.cols, targetRows: selected.rows, fontSize: selected.fontSize, virtualResolution: preset === "dense" || preset === "ultra" ? preset === "dense" ? "1920x1200" : "2560x1440" : "auto", scale: preset === "dense" ? 80 : preset === "ultra" ? 70 : 100, ...(resolution && "width" in resolution ? { virtualWidth: resolution.width, virtualHeight: resolution.height } : {}) });
  };

  const defaultDirectory = () => {
    if (directoryMode === "custom") return customDirectory.trim() || undefined;
    if (directoryMode === "last") return localStorage.getItem("controlweb.last_directory") ?? undefined;
    return undefined;
  };

  const createSession = async (interactive = false) => {
    const name = interactive ? window.prompt("Terminal name", "Terminal") : "Terminal";
    if (name === null) return;
    const cwd = interactive ? window.prompt("Initial directory (blank uses your default)", defaultDirectory() ?? "") : defaultDirectory() ?? "";
    try {
      const created = await api<Session>("/api/sessions", {
        method: "POST",
        body: JSON.stringify({ name, cwd: cwd || undefined }),
      });
      localStorage.setItem("controlweb.last_directory", created.cwd);
      const shouldOpenWeb = autoOpenWeb || openLocallyOnCreate;
      if (shouldOpenWeb) setSelectedId(created.id);
      await refresh(shouldOpenWeb ? created.id : undefined);
      setError("");
      if (openLocallyOnCreate) await openLocal(created);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Unable to create terminal");
    }
  };

  const refreshSelected = useCallback(() => {
    if (selectedId) void refresh(selectedId);
  }, [refresh, selectedId]);

  const renameSession = async (session: Session) => {
    const name = window.prompt("Rename terminal", session.name);
    if (name === null) return;
    try {
      await api<Session>(`/api/sessions/${session.id}`, { method: "PATCH", body: JSON.stringify({ name }) });
      await refresh(session.id);
    } catch (requestError) { setError(requestError instanceof Error ? requestError.message : "Unable to rename terminal"); }
  };

  const killSession = async (session: Session) => {
    if (!window.confirm(`Terminate ${session.name}? This closes its shell and processes.`)) return;
    try {
      await api(`/api/sessions/${session.id}`, { method: "DELETE" });
      await refresh();
    } catch (requestError) { setError(requestError instanceof Error ? requestError.message : "Unable to terminate terminal"); }
  };

  const openLocal = async (session: Session) => {
    try {
      await api(`/api/sessions/${session.id}/open-local`, { method: "POST" });
      await refresh(session.id);
      setError("");
    } catch (requestError) { setError(requestError instanceof Error ? requestError.message : "Unable to open local terminal"); }
  };

  const focusLocalTerminal = async (terminal: LocalTerminal) => {
    try {
      await api(`/api/local-terminals/${terminal.id}/focus`, { method: "POST" });
      setNotice(`Focused ${terminal.emulator} window.`);
      setError("");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Unable to focus local terminal");
    }
  };

  const reopenLocalTerminal = async (terminal: LocalTerminal) => {
    try {
      const created = await api<Session>(`/api/local-terminals/${terminal.id}/reopen-managed`, { method: "POST" });
      localStorage.setItem("controlweb.last_directory", created.cwd);
      setSelectedId(created.id);
      await refresh(created.id);
      setNotice(`Created ${created.name} as a new managed session. The original local terminal was not changed.`);
      setError("");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Unable to reopen local terminal");
    }
  };

  const updateOpenLocallyOnCreate = async (enabled: boolean) => {
    const previous = openLocallyOnCreate;
    setOpenLocallyOnCreate(enabled);
    try {
      const preferences = await api<{ open_locally_on_create: boolean }>("/api/preferences", {
        method: "PATCH",
        body: JSON.stringify({ open_locally_on_create: enabled }),
      });
      setOpenLocallyOnCreate(preferences.open_locally_on_create);
    } catch (requestError) {
      setOpenLocallyOnCreate(previous);
      setError(requestError instanceof Error ? requestError.message : "Unable to save terminal preference");
    }
  };

  const importSession = async (session: Session) => {
    try {
      await api<Session>(`/api/sessions/${session.id}/import`, { method: "POST" });
      await refresh(session.id);
      setError("");
    } catch (requestError) { setError(requestError instanceof Error ? requestError.message : "Unable to import terminal"); }
  };

  const changePassword = async (event: FormEvent) => {
    event.preventDefault();
    if (newPassword.length < 8) {
      setPasswordMessage("Use at least 8 characters.");
      return;
    }
    try {
      await api("/api/auth/change-password", {
        method: "POST",
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      setCurrentPassword("");
      setNewPassword("");
      setPasswordMessage("Password updated.");
    } catch (requestError) {
      setPasswordMessage(requestError instanceof Error ? requestError.message : "Unable to change password");
    }
  };

  if (authenticated === false) {
    return <main className="login-shell"><form className="login-card" onSubmit={async (event) => { event.preventDefault(); try { await api("/api/auth", { method: "POST", body: JSON.stringify({ token }) }); setToken(""); setAuthenticated(true); setError(""); await refresh(); } catch (requestError) { setError(requestError instanceof Error ? requestError.message : "Authentication failed"); } }}><div className="brand">CONTROLWEB</div><h1>Host terminal</h1><p>Enter the password configured for this machine.</p><input autoFocus type="password" value={token} onChange={(event) => setToken(event.target.value)} placeholder="Password" /><button type="submit">Authenticate</button>{error && <div className="error">{error}</div>}</form></main>;
  }

  const selected = sessions.find((session) => session.id === selectedId);
  const selectSession = (id: string) => { setSelectedId(id); setMobileSheet(null); };
  const sessionList = <div className="session-list"><div className="session-group-label">ATTACHABLE</div>{sessions.map((session) => <button key={session.id} className={`session-item ${session.id === selectedId ? "selected" : ""}`} onClick={() => selectSession(session.id)}><span className={`status-dot ${session.status === "attached" ? "online" : ""}`} /><span className="session-copy"><strong>{session.name}</strong><small>{session.managed ? "Managed tmux" : "External tmux"} · {session.cwd}</small></span><span className="session-state">{session.managed ? "Managed" : "External"}</span></button>)}{sessions.length === 0 && <div className="empty">{dependencyError || <>No tmux sessions found.<br />Create one to get started.</>}</div>}{localTerminals.length > 0 && <><div className="session-group-label">LOCAL TERMINALS</div>{localTerminals.map((terminal) => <LocalTerminalItem key={terminal.id} terminal={terminal} onFocus={() => void focusLocalTerminal(terminal)} onReopen={() => void reopenLocalTerminal(terminal)} />)}</>}</div>;
  const mobileSettings = <section className="mobile-settings-content"><div className="settings-section"><div className="section-kicker">Session behavior</div><label><input type="checkbox" checked={autoOpenWeb} onChange={(event) => setAutoOpenWeb(event.target.checked)} /> Auto-open new terminal in web</label><label><input type="checkbox" checked={openLocallyOnCreate} onChange={(event) => void updateOpenLocallyOnCreate(event.target.checked)} /> Open locally when creating</label><label className="mobile-control-field"><span>Default initial directory</span><select value={directoryMode} onChange={(event) => setDirectoryMode(event.target.value)}><option value="home">Home</option><option value="last">Last used directory</option><option value="custom">Custom path</option></select></label>{directoryMode === "custom" && <input value={customDirectory} onChange={(event) => setCustomDirectory(event.target.value)} placeholder="/home/minh" />}</div><div className="settings-section"><div className="section-kicker">Security</div><form onSubmit={(event) => void changePassword(event)}><h3>Change password</h3><input type="password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} placeholder="Current password" autoComplete="current-password" /><input type="password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} placeholder="New password" autoComplete="new-password" /><button type="submit" className="secondary-button">Update password</button>{passwordMessage && <div className="muted">{passwordMessage}</div>}</form></div><button className="secondary-button" onClick={() => void createSession(true)}>New Terminal…</button><p className="muted">Display controls are available directly from the Display button.</p></section>;
  return <main className="app-shell">
    <aside className="sidebar">
      <div className="sidebar-head">
        <div><div className="brand">CONTROLWEB</div><div className="muted">Persistent host sessions</div></div>
        <button className="new-button" onClick={() => void createSession()}>+ New Terminal</button>
        <button className="secondary-button" onClick={() => void createSession(true)}>New Terminal…</button>
      </div>
      {sessionList}
      <button className="settings-button" onClick={() => setSettingsOpen((open) => !open)}>Settings</button>
      {settingsOpen && <section className="settings-panel">
        <h2>Settings</h2>
        <label><input type="checkbox" checked={autoOpenWeb} onChange={(event) => setAutoOpenWeb(event.target.checked)} /> Auto-open new terminal in web</label>
        <label><input type="checkbox" checked={openLocallyOnCreate} onChange={(event) => void updateOpenLocallyOnCreate(event.target.checked)} /> Open locally when creating</label>
        <label>Default initial directory<select value={directoryMode} onChange={(event) => setDirectoryMode(event.target.value)}><option value="home">Home</option><option value="last">Last used directory</option><option value="custom">Custom path</option></select></label>
        {directoryMode === "custom" && <input value={customDirectory} onChange={(event) => setCustomDirectory(event.target.value)} placeholder="/home/minh" />}
        <TerminalDisplaySettings preferences={displayPreferences} actualSize={actualTerminalSize} onChange={updateDisplayPreferences} onPreset={selectDisplayPreset} onReset={() => setDisplayPreferences(DEFAULT_TERMINAL_DISPLAY)} />
        <button className="secondary-button" onClick={() => void createSession(true)}>New Terminal…</button>
        <form onSubmit={(event) => void changePassword(event)}><h3>Change password</h3><input type="password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} placeholder="Current password" autoComplete="current-password" /><input type="password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} placeholder="New password" autoComplete="new-password" /><button type="submit">Update password</button>{passwordMessage && <div className="muted">{passwordMessage}</div>}</form>
        <p className="muted">External tmux sessions are attachable. Local terminals outside tmux are informational only and cannot be safely attached retroactively.</p>
      </section>}
    </aside>
    <section className="workspace">
      {selected ? <><header className="workspace-head"><div className="workspace-title"><div className="mobile-brand">CONTROLWEB</div><h1>{selected.name}</h1><div className="session-meta">{selected.managed ? "Managed" : "External"} · {selected.cwd}</div></div><div className="mobile-header-actions"><span className={`status-dot ${selected.status === "attached" ? "online" : ""}`} /><button type="button" className="icon-button" onClick={() => setMobileSheet("more")} aria-label="More session actions">⋮</button></div><div className="workspace-actions"><button onClick={() => void openLocal(selected)}>Open locally</button>{selected.managed ? <><button onClick={() => void renameSession(selected)}>Rename</button><button className="danger" onClick={() => void killSession(selected)}>Terminate</button></> : <button onClick={() => void importSession(selected)}>Import / Manage</button>}</div></header><TerminalView key={selected.id} session={selected} onError={setError} onConnected={refreshSelected} displayPreferences={displayPreferences} onActualSize={setActualTerminalSize} onOpenSessions={() => setMobileSheet("sessions")} onOpenDisplay={() => setMobileSheet("display")} onOpenSettings={() => setMobileSheet("settings")} onOpenMore={() => setMobileSheet("more")} /></> : <div className="welcome"><div className="brand">CONTROLWEB</div><h1>Your terminals, wherever you are.</h1><p>Create a persistent host terminal to begin.</p><button className="new-button" onClick={() => void createSession()}>+ New Terminal</button></div>}
      {mobileSheet && selected && <div className="mobile-sheet-layer"><button type="button" className="mobile-sheet-backdrop" onClick={() => setMobileSheet(null)} aria-label="Close panel" /><section className={`mobile-sheet ${mobileSheet}-sheet`}><div className="sheet-grabber" /><div className="sheet-header"><div><div className="brand">CONTROLWEB</div><h2>{mobileSheet === "display" ? "Terminal Display" : mobileSheet === "sessions" ? "Sessions" : mobileSheet === "settings" ? "Settings" : "Session actions"}</h2></div><button type="button" className="icon-button" onClick={() => setMobileSheet(null)} aria-label="Close panel">×</button></div>{mobileSheet === "display" && <MobileDisplayControls preferences={displayPreferences} actualSize={actualTerminalSize} onChange={updateDisplayPreferences} onPreset={selectMobileDensityPreset} onReset={() => setDisplayPreferences(DEFAULT_TERMINAL_DISPLAY)} onDone={() => setMobileSheet(null)} />}{mobileSheet === "sessions" && <><button className="new-button" onClick={() => void createSession()}>+ New Terminal</button>{sessionList}</>}{mobileSheet === "settings" && mobileSettings}{mobileSheet === "more" && <div className="mobile-more-actions"><button type="button" onClick={() => { setMobileSheet(null); void openLocal(selected); }}>Open locally</button>{selected.managed ? <><button type="button" onClick={() => { setMobileSheet(null); void renameSession(selected); }}>Rename</button><button type="button" className="danger" onClick={() => { setMobileSheet(null); void killSession(selected); }}>Terminate</button></> : <button type="button" onClick={() => { setMobileSheet(null); void importSession(selected); }}>Import / Manage</button>}<button type="button" onClick={() => setMobileSheet("settings")}>Settings</button></div>}</section></div>}
      {notice && <div className="toast notice">{notice}</div>}{error && <div className="toast error">{error}</div>}
    </section>
  </main>;
}

function LocalTerminalItem({ terminal, onFocus, onReopen }: { terminal: LocalTerminal; onFocus: () => void; onReopen: () => void }) {
  return <div className="session-item local-only"><span className="status-dot" /><span className="session-copy"><strong>{terminal.title}</strong><small>{terminal.emulator} · {terminal.command} · {terminal.tty} · {terminal.cwd}</small><span className="local-actions"><button type="button" onClick={onFocus} disabled={terminal.window_id === undefined}>Focus</button><button type="button" onClick={onReopen}>Reopen as managed</button></span></span><span className="session-state">Local only</span></div>;
}

function TerminalView({ session, onError, onConnected, displayPreferences, onActualSize, onOpenSessions, onOpenDisplay, onOpenSettings, onOpenMore }: { session: Session; onError: (message: string) => void; onConnected: () => void; displayPreferences: TerminalDisplayPreferences; onActualSize: (size: TerminalSize) => void; onOpenSessions: () => void; onOpenDisplay: () => void; onOpenSettings: () => void; onOpenMore: () => void }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const socketRef = useRef<WebSocket | null>(null);
  const historyRefreshRef = useRef<(() => void) | null>(null);
  const displayPreferencesRef = useRef(displayPreferences);
  const displayResizeRef = useRef<(() => void) | null>(null);
  const [connected, setConnected] = useState(false);
  const [atLatest, setAtLatest] = useState(true);
  const [hasSelection, setHasSelection] = useState(false);
  const [selectionLength, setSelectionLength] = useState(0);
  const [mobileKeysExpanded, setMobileKeysExpanded] = useState(() => storedBoolean(MOBILE_KEYS_STORAGE_KEY, false));
  const [mobileKeyGroup, setMobileKeyGroup] = useState<MobileKeyGroup>("basic");

  useEffect(() => {
    displayPreferencesRef.current = displayPreferences;
    if (!document.hidden) displayResizeRef.current?.();
  }, [displayPreferences]);
  useEffect(() => { localStorage.setItem(MOBILE_KEYS_STORAGE_KEY, String(mobileKeysExpanded)); }, [mobileKeysExpanded]);

  const send = useCallback((message: object) => {
    if (socketRef.current?.readyState === WebSocket.OPEN) socketRef.current.send(JSON.stringify(message));
  }, []);

  useEffect(() => {
    if (!containerRef.current) return;
    const terminal = new Terminal({ cursorBlink: true, convertEol: false, fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: displayPreferencesRef.current.fontSize, scrollback: 10000, scrollSensitivity: 1, scrollOnUserInput: false, theme: { background: "#0b1016", foreground: "#d9e2ef", cursor: "#63d7ff" } });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(containerRef.current);
    terminalRef.current = terminal;
    fitRef.current = fit;
    const cleanupTerminalTextarea = terminal.textarea
      ? configureTerminalTextarea(terminal.textarea, Boolean(terminal.options.screenReaderMode))
      : () => undefined;
    let disposed = false;
    let retryTimer: number | undefined;
    let resizeTimer: number | undefined;
    let resizeFrame: number | undefined;
    let selectionFinishTimer: number | undefined;
    let pendingActive = false;
    let opened = false;
    let lastSentSize = "";
    let followOutput = true;
    let writingOutput = false;
    let touchY: number | undefined;
    let touchRemainder = 0;
    let lastReportedSize = "";
    let lastAppliedLayout = "";
    let lastObservedContainer = "";
    let selectionInProgress = false;
    let selectionHasMoved = false;
    let selectionPointer: { clientX: number; clientY: number; screenX: number; screenY: number; altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean } | undefined;
    let interactionState: SelectionInteractionState = "LIVE_BOTTOM";
    let historyView = false;
    let historyCapturePending = false;
    let historyCaptureStarted = false;
    let pendingHistoryScroll = 0;

    const applyDisplayPreferences = () => {
      const preferences = displayPreferencesRef.current;
      const virtualDisplay = deriveVirtualDisplay(preferences);
      const virtualModeActive = preferences.virtualResolution !== "auto" || preferences.scale !== 100;
      terminal.options.fontSize = virtualModeActive ? virtualDisplay.fontSize : clampFontSize(preferences.fontSize);
      try { fit.fit(); } catch { return; }
      const grid = virtualModeActive ? virtualDisplay.targetGrid : targetGrid(preferences);
      const shouldFitTarget = virtualModeActive ? preferences.fitToScreen : Boolean(grid && preferences.mode === "preset" && preferences.preset !== "compact" && preferences.preset !== "balanced");
      if (!grid || !shouldFitTarget) return;
      const startingFontSize = virtualModeActive ? virtualDisplay.fontSize : clampFontSize(preferences.fontSize);
      for (let fontSize = startingFontSize; fontSize >= MIN_TERMINAL_FONT_SIZE; fontSize -= 1) {
        terminal.options.fontSize = fontSize;
        try { fit.fit(); } catch { return; }
        if (terminal.cols >= grid.cols && terminal.rows >= grid.rows) break;
      }
    };

    const isAtLatest = () => {
      const buffer = terminal.buffer.active;
      return buffer.viewportY >= buffer.baseY;
    };

    const syncScrollState = () => {
      const latest = isAtLatest();
      setAtLatest(latest);
      if (!historyView && !writingOutput && !selectionInProgress && !terminal.hasSelection()) {
        followOutput = latest;
        interactionState = latest ? "LIVE_BOTTOM" : "SCROLLED_HISTORY";
      }
    };

    const canUseLocalScrollback = () => terminal.modes.mouseTrackingMode === "none" && terminal.buffer.active.type === "normal";

    const requestHistoryCapture = (amount: number) => {
      if (amount >= 0 || terminal.modes.mouseTrackingMode !== "none" || terminal.buffer.active.type !== "alternate") return false;
      pendingHistoryScroll += amount;
      if (historyCapturePending) return true;
      historyCapturePending = true;
      historyView = true;
      followOutput = false;
      interactionState = transitionSelectionInteraction(interactionState, { type: "wheel", direction: "up" });
      send({ type: "capture", start: -10000, end: null });
      return true;
    };

    const currentSize = () => {
      const container = containerRef.current;
      if (!container || container.clientWidth < 2 || container.clientHeight < 2) return null;
      const preferences = displayPreferencesRef.current;
      const layoutKey = `${container.clientWidth}x${container.clientHeight}:${JSON.stringify(preferences)}`;
      if (layoutKey !== lastAppliedLayout) {
        applyDisplayPreferences();
        lastAppliedLayout = layoutKey;
      }
      const cols = terminal.cols;
      const rows = terminal.rows;
      if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 2 || rows < 2) return null;
      const size = { cols, rows, fontSize: Number(terminal.options.fontSize) };
      const key = `${size.cols}x${size.rows}@${size.fontSize}`;
      if (key !== lastReportedSize) {
        lastReportedSize = key;
        onActualSize(size);
      }
      return size;
    };

    const sendResize = (active: boolean) => {
      if (disposed || document.hidden) return;
      const socket = socketRef.current;
      const size = currentSize();
      if (!socket || socket.readyState !== WebSocket.OPEN || !size) return;
      const key = `${size.cols}x${size.rows}`;
      if (!opened) {
        socket.send(JSON.stringify({ type: "open", cols: size.cols, rows: size.rows }));
        opened = true;
        lastSentSize = key;
        return;
      }
      if (!active && key === lastSentSize) return;
      socket.send(JSON.stringify({ type: "resize", cols: size.cols, rows: size.rows, active }));
      lastSentSize = key;
    };

    const scheduleResize = (active = false) => {
      if (disposed || (document.hidden && !active)) return;
      pendingActive = pendingActive || active;
      if (resizeTimer !== undefined) window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        resizeFrame = window.requestAnimationFrame(() => {
          resizeTimer = undefined;
          resizeFrame = undefined;
          const shouldActivate = pendingActive;
          pendingActive = false;
          sendResize(shouldActivate);
        });
      }, 40);
    };
    displayResizeRef.current = () => scheduleResize(true);

    const connect = () => {
      if (disposed) return;
      opened = false;
      lastSentSize = "";
      const socket = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}${appBase}/ws/sessions/${session.id}`);
      socketRef.current = socket;
      socket.addEventListener("open", () => { setConnected(true); onConnected(); terminal.focus(); scheduleResize(true); });
      socket.addEventListener("message", (event) => {
        const frame = JSON.parse(event.data) as { type: string; data?: string; done?: boolean; message?: string; code?: string };
        if (frame.type === "attached") {
          followOutput = true;
          if (!historyView) terminal.scrollToBottom();
          syncScrollState();
        }
        if (frame.type === "captured") {
          if (!historyCaptureStarted) {
            historyCaptureStarted = true;
            terminal.reset();
            setHasSelection(false);
          }
          terminal.write((frame.data ?? "").replace(/\r?\n/g, "\r\n"), () => {
            if (!frame.done) return;
            historyCaptureStarted = false;
            historyCapturePending = false;
            terminal.scrollToBottom();
            const amount = pendingHistoryScroll;
            pendingHistoryScroll = 0;
            if (amount) terminal.scrollLines(amount);
            syncScrollState();
          });
        }
        if (frame.type === "data" && frame.data) {
          if (historyView) return;
          const data = decode(frame.data);
          const shouldFollow = shouldFollowTerminalOutput(followOutput, selectionInProgress, terminal.hasSelection());
          writingOutput = true;
          terminal.write(data, () => {
            writingOutput = false;
            if (shouldFollow && shouldFollowTerminalOutput(followOutput, selectionInProgress, terminal.hasSelection())) terminal.scrollToBottom();
            syncScrollState();
          });
        }
        if (frame.type === "error") onError(frame.message ?? (frame.code === "tmux_unavailable" ? "tmux is unavailable on the host" : "Terminal connection error"));
      });
      socket.addEventListener("close", () => { opened = false; lastSentSize = ""; setConnected(false); if (!disposed) retryTimer = window.setTimeout(connect, 1500); });
    };
    connect();
    const dataDisposable = terminal.onData((data) => send({ type: "input", data: encode(data) }));
    const scrollDisposable = terminal.onScroll(syncScrollState);
    const syncSelectionMetadata = () => {
      setHasSelection(terminal.hasSelection());
      setSelectionLength(terminal.getSelection().length);
    };
    const selectionDisposable = terminal.onSelectionChange(() => {
      syncSelectionMetadata();
      const selected = terminal.hasSelection();
      if (!selected && !selectionInProgress) {
        followOutput = isAtLatest();
      }
    });
    const copySelection = async () => {
      const selection = terminal.getSelection();
      if (!selection) return;
      if (!await copyTextToClipboard(selection)) onError("Copy failed; clipboard unavailable");
    };
    terminal.attachCustomKeyEventHandler((event) => {
      const copyShortcut = isTerminalCopyShortcut(event, /Mac/i.test(navigator.platform));
      if (event.type === "keydown" && copyShortcut && terminal.hasSelection()) {
        interactionState = transitionSelectionInteraction(interactionState, { type: "copy-start" });
        event.preventDefault();
        void copySelection().finally(() => {
          interactionState = transitionSelectionInteraction(interactionState, { type: "copy-end", hasSelection: terminal.hasSelection(), atLatest: isAtLatest() });
        });
        return false;
      }
      return true;
    });
    const getWheelAmount = (event: WheelEvent) => {
      const unit = event.deltaMode === 1 ? 1 : event.deltaMode === 2 ? terminal.rows : 16;
      return Math.max(1, Math.round(Math.abs(event.deltaY) / unit)) * Math.sign(event.deltaY);
    };
    const scrollLocalWheel = (event: WheelEvent) => {
      const amount = getWheelAmount(event);
      if (amount === 0) return false;
      interactionState = transitionSelectionInteraction(interactionState, { type: "wheel", direction: amount < 0 ? "up" : "down" });
      terminal.scrollLines(amount);
      event.preventDefault();
      return true;
    };
    terminal.attachCustomWheelEventHandler((event) => {
      if (selectionInProgress && selectionHasMoved && canUseLocalScrollback()) {
        scrollLocalWheel(event);
        return false;
      }
      if (!canUseLocalScrollback()) {
        if (requestHistoryCapture(getWheelAmount(event))) {
          event.preventDefault();
          return false;
        }
        return true;
      }
      scrollLocalWheel(event);
      return false;
    });
    const observer = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (!entry) return;
      const nextSize = `${Math.round(entry.contentRect.width)}x${Math.round(entry.contentRect.height)}`;
      if (nextSize === lastObservedContainer) return;
      lastObservedContainer = nextSize;
      scheduleResize(true);
    });
    observer.observe(containerRef.current);
    const onViewportResize = () => scheduleResize(true);
    const onVisibilityChange = () => { if (document.hidden) finishSelection(); else scheduleResize(true); };
    const onWindowFocus = () => scheduleResize(true);
    const selectionEdgeAmount = (clientY: number) => {
      const element = terminal.element;
      if (!element || terminal.rows < 1) return 0;
      const bounds = element.getBoundingClientRect();
      if (clientY < bounds.top || clientY > bounds.bottom) return 0;
      return getSelectionEdgeScrollAmount(clientY, { top: bounds.top, bottom: bounds.bottom }, bounds.height / terminal.rows);
    };
    const refreshSelection = () => {
      const element = terminal.element;
      const pointer = selectionPointer;
      if (!element || !pointer) return;
      element.dispatchEvent(new MouseEvent("mousemove", {
        bubbles: true,
        buttons: 1,
        clientX: pointer.clientX,
        clientY: pointer.clientY,
        screenX: pointer.screenX,
        screenY: pointer.screenY,
        altKey: pointer.altKey,
        ctrlKey: pointer.ctrlKey,
        metaKey: pointer.metaKey,
        shiftKey: pointer.shiftKey,
      }));
    };
    const selectionAutoScroller = createSelectionAutoScroller({
      requestAnimationFrame: (callback) => window.requestAnimationFrame(callback),
      cancelAnimationFrame: (frame) => window.cancelAnimationFrame(frame),
      scrollLines: (amount) => terminal.scrollLines(amount),
      refreshSelection,
      isActive: () => selectionInProgress && selectionHasMoved && canUseLocalScrollback(),
    });
    const updateSelectionEdge = (event: MouseEvent) => {
      if (!selectionInProgress || !selectionHasMoved || !canUseLocalScrollback()) return;
      selectionPointer = {
        clientX: event.clientX,
        clientY: event.clientY,
        screenX: event.screenX,
        screenY: event.screenY,
        altKey: event.altKey,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        shiftKey: event.shiftKey,
      };
      const amount = selectionEdgeAmount(event.clientY);
      interactionState = transitionSelectionInteraction(interactionState, {
        type: "edge",
        direction: amount < 0 ? "up" : amount > 0 ? "down" : null,
      });
      selectionAutoScroller.setAmount(amount);
    };
    const finishSelection = () => {
      if (!selectionInProgress) {
        selectionAutoScroller.stop();
        return;
      }
      selectionAutoScroller.stop();
      selectionInProgress = false;
      selectionHasMoved = false;
      selectionPointer = undefined;
      if (selectionFinishTimer !== undefined) window.clearTimeout(selectionFinishTimer);
      selectionFinishTimer = window.setTimeout(() => {
        selectionFinishTimer = undefined;
        const hasSelection = terminal.hasSelection();
        interactionState = transitionSelectionInteraction(interactionState, { type: "mouseup", hasSelection, atLatest: isAtLatest() });
        if (!hasSelection) followOutput = isAtLatest();
      }, 0);
    };
    const onMouseDown = (event: MouseEvent) => {
      if (event.button !== 0 || !canUseLocalScrollback()) return;
      selectionInProgress = true;
      selectionHasMoved = false;
      selectionPointer = {
        clientX: event.clientX,
        clientY: event.clientY,
        screenX: event.screenX,
        screenY: event.screenY,
        altKey: event.altKey,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        shiftKey: event.shiftKey,
      };
      interactionState = transitionSelectionInteraction(interactionState, { type: "mousedown" });
    };
    const onMouseMove = (event: MouseEvent) => {
      if (!selectionInProgress || !(event.buttons & 1) || !canUseLocalScrollback()) return;
      selectionHasMoved = true;
      updateSelectionEdge(event);
      window.setTimeout(syncSelectionMetadata, 0);
    };
    const onMouseUp = () => {
      finishSelection();
    };
    const onWindowBlur = () => finishSelection();
    const onContainerKeyDown = (event: KeyboardEvent) => {
      if (!isCtrlBackspace(event)) return;
      event.preventDefault();
      event.stopPropagation();
      sendBackwardWordDelete((data) => terminal.input(data));
    };
    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length !== 1) {
        touchY = undefined;
        touchRemainder = 0;
        return;
      }
      touchY = event.touches[0].clientY;
      touchRemainder = 0;
      terminal.focus();
    };
    const onTouchMove = (event: TouchEvent) => {
      if (touchY === undefined || event.touches.length !== 1) return;
      const currentY = event.touches[0].clientY;
      const delta = currentY - touchY;
      touchY = currentY;
      touchRemainder += delta;
      const lineHeight = 16;
      const lines = Math.trunc(touchRemainder / lineHeight);
      if (lines === 0) return;
      touchRemainder -= lines * lineHeight;
      if (!canUseLocalScrollback()) {
        if (lines < 0 && requestHistoryCapture(lines)) event.preventDefault();
        return;
      }
      event.preventDefault();
      terminal.scrollLines(lines);
    };
    const onTouchEnd = () => {
      touchY = undefined;
      touchRemainder = 0;
    };
    const onSelectionWheel = (event: WheelEvent) => {
      if (!selectionInProgress || !selectionHasMoved || !canUseLocalScrollback()) return;
      if (!scrollLocalWheel(event)) return;
      event.stopPropagation();
    };
    const touchOptions: AddEventListenerOptions = { passive: false };
    window.visualViewport?.addEventListener("resize", onViewportResize);
    window.visualViewport?.addEventListener("scroll", onViewportResize, { passive: true });
    window.addEventListener("resize", onViewportResize);
    window.addEventListener("orientationchange", onViewportResize);
    window.addEventListener("focus", onWindowFocus);
    window.addEventListener("blur", onWindowBlur);
    document.addEventListener("visibilitychange", onVisibilityChange);
    containerRef.current.addEventListener("mousedown", onMouseDown);
    window.addEventListener("mousemove", onMouseMove, true);
    document.addEventListener("mouseup", onMouseUp);
    containerRef.current.addEventListener("wheel", onSelectionWheel, { capture: true, passive: false });
    containerRef.current.addEventListener("keydown", onContainerKeyDown, true);
    containerRef.current.addEventListener("touchstart", onTouchStart, touchOptions);
    containerRef.current.addEventListener("touchmove", onTouchMove, touchOptions);
    containerRef.current.addEventListener("touchend", onTouchEnd, touchOptions);
    containerRef.current.addEventListener("touchcancel", onTouchEnd, touchOptions);
    historyRefreshRef.current = () => {
      if (!historyView) {
        terminal.scrollToBottom();
        terminal.focus();
        return;
      }
      historyView = false;
      historyCapturePending = false;
      historyCaptureStarted = false;
      pendingHistoryScroll = 0;
      followOutput = true;
      interactionState = transitionSelectionInteraction(interactionState, { type: "latest" });
      terminal.reset();
      terminal.scrollToBottom();
      terminal.focus();
      send({ type: "refresh" });
    };
    scheduleResize(true);
    document.fonts?.ready.then(() => scheduleResize(true));
    return () => {
      disposed = true;
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
      if (resizeTimer !== undefined) window.clearTimeout(resizeTimer);
      if (resizeFrame !== undefined) window.cancelAnimationFrame(resizeFrame);
      if (selectionFinishTimer !== undefined) window.clearTimeout(selectionFinishTimer);
      selectionAutoScroller.stop();
      observer.disconnect();
      window.visualViewport?.removeEventListener("resize", onViewportResize);
      window.visualViewport?.removeEventListener("scroll", onViewportResize);
      window.removeEventListener("resize", onViewportResize);
      window.removeEventListener("orientationchange", onViewportResize);
      window.removeEventListener("focus", onWindowFocus);
      window.removeEventListener("blur", onWindowBlur);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      containerRef.current?.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("mousemove", onMouseMove, true);
      document.removeEventListener("mouseup", onMouseUp);
      containerRef.current?.removeEventListener("wheel", onSelectionWheel, true);
      containerRef.current?.removeEventListener("keydown", onContainerKeyDown, true);
      containerRef.current?.removeEventListener("touchstart", onTouchStart, touchOptions);
      containerRef.current?.removeEventListener("touchmove", onTouchMove, touchOptions);
      containerRef.current?.removeEventListener("touchend", onTouchEnd, touchOptions);
      containerRef.current?.removeEventListener("touchcancel", onTouchEnd, touchOptions);
      dataDisposable.dispose();
      scrollDisposable.dispose();
      selectionDisposable.dispose();
      cleanupTerminalTextarea();
      socketRef.current?.close();
      terminal.dispose();
      terminalRef.current = null;
      socketRef.current = null;
      displayResizeRef.current = null;
      historyRefreshRef.current = null;
    };
  }, [onConnected, onError, send, session.id]);

  const sendInput = (value: string) => { send({ type: "input", data: encode(value) }); terminalRef.current?.focus(); };
  const control = (label: string, value: string) => <button type="button" onClick={() => sendInput(value)}>{label}</button>;
  const backwardWordDeleteControl = <button type="button" onClick={() => sendBackwardWordDelete(sendInput)}>Ctrl+Bksp</button>;
  const scrollPage = (pages: number) => { terminalRef.current?.scrollPages(pages); terminalRef.current?.focus(); };
  const jumpToLatest = () => { if (historyRefreshRef.current) historyRefreshRef.current(); else { terminalRef.current?.scrollToBottom(); terminalRef.current?.focus(); } };
  const paste = async () => { try { const text = await navigator.clipboard.readText(); send({ type: "input", data: encode(text) }); terminalRef.current?.focus(); } catch { onError("Clipboard permission was denied"); } };
  const copySelection = async () => { const selection = terminalRef.current?.getSelection() ?? ""; if (!selection) return; if (!await copyTextToClipboard(selection)) onError("Copy failed; clipboard unavailable"); };
  const mobileKeyButtons = mobileKeyGroup === "basic"
    ? <>{control("Esc", "\x1b")}{control("Ctrl", "\x03")}{control("Alt", "\x1b")}{control("Tab", "\t")}{control("↑", "\x1b[A")}{control("↓", "\x1b[B")}{control("←", "\x1b[D")}{control("→", "\x1b[C")}</>
    : mobileKeyGroup === "function"
      ? <>{FUNCTION_KEYS.map(([label, value]) => control(label, value))}</>
      : mobileKeyGroup === "ctrl"
        ? <>{control("Ctrl+C", "\x03")}{control("Ctrl+D", "\x04")}{control("Ctrl+L", "\x0c")}{control("Ctrl+Z", "\x1a")}{backwardWordDeleteControl}</>
        : <>{control("Home", "\x1b[H")}{control("End", "\x1b[F")}{control("PgUp", "\x1b[5~")}{control("PgDn", "\x1b[6~")}<button type="button" onClick={jumpToLatest}>Latest</button></>;
  return <div className="terminal-pane">
    <div className="terminal-status"><span className={`status-dot ${connected ? "online" : "offline"}`} />{connected ? "Connected" : "Connecting…"}{!atLatest && <button type="button" className="latest-button" onClick={jumpToLatest}>Jump to latest</button>}</div>
    <div className="terminal-container" ref={containerRef} data-has-selection={hasSelection} data-selection-length={selectionLength} />
    <div className="terminal-toolbar desktop-terminal-controls">{control("Esc", "\x1b")}{control("Ctrl", "\x03")}{control("Alt", "\x1b")}{control("Tab", "\t")}{control("↑", "\x1b[A")}{control("↓", "\x1b[B")}{control("←", "\x1b[D")}{control("→", "\x1b[C")}</div>
    {displayPreferences.functionKeys && <div className="terminal-toolbar function-keys desktop-terminal-controls">{FUNCTION_KEYS.map(([label, value]) => control(label, value))}</div>}
    <div className="terminal-toolbar secondary desktop-terminal-controls">{hasSelection && <button type="button" onClick={() => void copySelection()}>Copy selection</button>}{control("Ctrl+C", "\x03")}{control("Ctrl+D", "\x04")}{control("Ctrl+L", "\x0c")}{control("Ctrl+Z", "\x1a")}{control("Home", "\x1b[H")}{control("End", "\x1b[F")}{control("PgUp", "\x1b[5~")}{control("PgDn", "\x1b[6~")}<button type="button" onClick={() => scrollPage(-1)}>Scroll up</button><button type="button" onClick={() => scrollPage(1)}>Scroll down</button><button type="button" onClick={jumpToLatest}>Latest</button><button type="button" onClick={() => void paste()}>Paste clipboard</button></div>
    <div className="mobile-key-area"><div className={`mobile-key-panel ${mobileKeysExpanded ? "expanded" : ""}`}>{mobileKeysExpanded && <><div className="mobile-key-tabs"><button type="button" className={mobileKeyGroup === "basic" ? "selected" : ""} onClick={() => setMobileKeyGroup("basic")}>Basic</button>{displayPreferences.functionKeys && <button type="button" className={mobileKeyGroup === "function" ? "selected" : ""} onClick={() => setMobileKeyGroup("function")}>F1–12</button>}<button type="button" className={mobileKeyGroup === "ctrl" ? "selected" : ""} onClick={() => setMobileKeyGroup("ctrl")}>Ctrl</button><button type="button" className={mobileKeyGroup === "navigation" ? "selected" : ""} onClick={() => setMobileKeyGroup("navigation")}>Nav</button></div><div className="terminal-toolbar mobile-key-buttons">{hasSelection && <button type="button" onClick={() => void copySelection()}>Copy</button>}{mobileKeyButtons}<button type="button" onClick={() => void paste()}>Paste</button></div></>}</div><nav className="mobile-bottom-nav"><button type="button" onClick={onOpenSessions}><span>☰</span>Sessions</button><button type="button" className="mobile-display-button" onClick={onOpenDisplay}><span>▣</span>Display</button><button type="button" className={mobileKeysExpanded ? "active" : ""} onClick={() => setMobileKeysExpanded((expanded) => !expanded)}><span>⌨</span>Keys</button><button type="button" onClick={onOpenMore}><span>⋮</span>More</button></nav></div>
  </div>;
}
