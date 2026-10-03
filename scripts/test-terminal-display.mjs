import assert from "node:assert/strict";
import {
  DEFAULT_TERMINAL_DISPLAY,
  DISPLAY_PRESETS,
  clampFontSize,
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
console.log("terminal display profile calculations: OK");
