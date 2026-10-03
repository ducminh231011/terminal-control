import assert from "node:assert/strict";
import {
  DEFAULT_TERMINAL_DISPLAY,
  DISPLAY_PRESETS,
  SCALE_PRESETS,
  VIRTUAL_RESOLUTION_PRESETS,
  clampFontSize,
  deriveVirtualDisplay,
  normalizeTerminalDisplay,
  targetGrid,
} from "../web/src/terminalDisplay.ts";

assert.equal(targetGrid(DEFAULT_TERMINAL_DISPLAY), undefined);
assert.deepEqual(targetGrid({ ...DEFAULT_TERMINAL_DISPLAY, mode: "preset", preset: "dense", targetCols: 120, targetRows: 36 }), { cols: 120, rows: 36 });
const portrait = targetGrid({ ...DEFAULT_TERMINAL_DISPLAY, mode: "preset", aspect: "portrait", targetCols: 120, targetRows: 36 });
assert.ok(portrait && portrait.cols < portrait.rows);
assert.equal(clampFontSize(2), 7);
assert.equal(clampFontSize(99), 20);
assert.equal(normalizeTerminalDisplay({ mode: "preset", preset: "very-dense", fontSize: 1 }).fontSize, 7);
assert.equal(DISPLAY_PRESETS["very-dense"].fontSize, 8);
assert.equal(SCALE_PRESETS.includes(75), true);
assert.equal(VIRTUAL_RESOLUTION_PRESETS.some((resolution) => resolution.id === "1920x1080"), true);
const normalVirtual = deriveVirtualDisplay({ ...DEFAULT_TERMINAL_DISPLAY, virtualResolution: "1280x720", scale: 100 });
const denseVirtual = deriveVirtualDisplay({ ...DEFAULT_TERMINAL_DISPLAY, virtualResolution: "1920x1080", scale: 70 });
assert.ok(normalVirtual.targetGrid.cols > 2 && normalVirtual.targetGrid.rows > 2);
assert.ok(denseVirtual.targetGrid.cols > normalVirtual.targetGrid.cols);
assert.ok(denseVirtual.fontSize < normalVirtual.fontSize);
const readableVirtual = deriveVirtualDisplay({ ...DEFAULT_TERMINAL_DISPLAY, virtualResolution: "1920x1080", scale: 125 });
assert.ok(readableVirtual.fontSize > denseVirtual.fontSize);
const wideVirtual = deriveVirtualDisplay({ ...DEFAULT_TERMINAL_DISPLAY, virtualResolution: "custom", virtualWidth: 1920, virtualHeight: 1080, aspect: "21:9", scale: 100 });
const portraitVirtual = deriveVirtualDisplay({ ...DEFAULT_TERMINAL_DISPLAY, virtualResolution: "custom", virtualWidth: 1080, virtualHeight: 1920, aspect: "portrait", scale: 100 });
assert.ok(wideVirtual.targetGrid.cols / wideVirtual.targetGrid.rows > normalVirtual.targetGrid.cols / normalVirtual.targetGrid.rows);
assert.ok(portraitVirtual.targetGrid.cols < portraitVirtual.targetGrid.rows);
assert.deepEqual(deriveVirtualDisplay({ ...DEFAULT_TERMINAL_DISPLAY, virtualResolution: "custom", virtualWidth: 1600, virtualHeight: 1200, aspect: "4:3", scale: 100 }).virtual, { width: 1600, height: 1200 });
assert.deepEqual(deriveVirtualDisplay({ ...DEFAULT_TERMINAL_DISPLAY, virtualResolution: "custom", virtualWidth: 1600, virtualHeight: 800, aspect: "16:9", lockAspect: true, scale: 100 }).virtual, { width: 1600, height: 900 });
assert.deepEqual(deriveVirtualDisplay({ ...DEFAULT_TERMINAL_DISPLAY, virtualResolution: "custom", virtualWidth: 1600, virtualHeight: 800, aspect: "auto", lockAspect: true, scale: 100 }).virtual, { width: 1600, height: 800 });
assert.equal(normalizeTerminalDisplay({ virtualResolution: "invalid", virtualWidth: 1, virtualHeight: 99999, scale: 999 }).scale, 150);
assert.equal(normalizeTerminalDisplay({ virtualResolution: "invalid", virtualWidth: 1, virtualHeight: 99999, scale: 999 }).virtualWidth, 320);
console.log("terminal display profile calculations: OK");
