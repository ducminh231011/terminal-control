import assert from "node:assert/strict";
import {
  createSelectionAutoScroller,
  getSelectionEdgeScrollAmount,
  shouldFollowTerminalOutput,
  transitionSelectionInteraction,
} from "../web/src/terminalSelection.ts";

assert.equal(getSelectionEdgeScrollAmount(104, { top: 100, bottom: 500 }, 16), -2);
assert.equal(getSelectionEdgeScrollAmount(100, { top: 100, bottom: 500 }, 16), -2);
assert.equal(getSelectionEdgeScrollAmount(300, { top: 100, bottom: 500 }, 16), 0);
assert.equal(getSelectionEdgeScrollAmount(496, { top: 100, bottom: 500 }, 16), 2);
assert.equal(getSelectionEdgeScrollAmount(500, { top: 100, bottom: 500 }, 16), 2);
assert.equal(getSelectionEdgeScrollAmount(300, { top: 100, bottom: 500 }, 32), 0);

assert.equal(transitionSelectionInteraction("LIVE_BOTTOM", { type: "wheel", direction: "up" }), "SCROLLED_HISTORY");
assert.equal(transitionSelectionInteraction("SCROLLED_HISTORY", { type: "mousedown" }), "SELECTING");
assert.equal(transitionSelectionInteraction("SELECTING", { type: "edge", direction: "up" }), "SELECTING_AUTOSCROLL_UP");
assert.equal(transitionSelectionInteraction("SELECTING_AUTOSCROLL_UP", { type: "edge", direction: null }), "SELECTING");
assert.equal(transitionSelectionInteraction("SELECTING", { type: "edge", direction: "down" }), "SELECTING_AUTOSCROLL_DOWN");
assert.equal(transitionSelectionInteraction("SELECTING", { type: "mouseup", hasSelection: true, atLatest: false }), "SELECTION_HELD");
assert.equal(transitionSelectionInteraction("SELECTING", { type: "mouseup", hasSelection: false, atLatest: false }), "SCROLLED_HISTORY");
assert.equal(transitionSelectionInteraction("SELECTION_HELD", { type: "copy-start" }), "COPYING");
assert.equal(transitionSelectionInteraction("COPYING", { type: "copy-end", hasSelection: true, atLatest: false }), "SELECTION_HELD");
assert.equal(transitionSelectionInteraction("SELECTION_HELD", { type: "latest" }), "LIVE_BOTTOM");

assert.equal(shouldFollowTerminalOutput(true, false, false), true);
assert.equal(shouldFollowTerminalOutput(true, true, false), false);
assert.equal(shouldFollowTerminalOutput(true, false, true), false);

let nextFrame = 1;
const callbacks = new Map();
const scrolled = [];
let refreshes = 0;
const scroller = createSelectionAutoScroller({
  requestAnimationFrame(callback) {
    const id = nextFrame++;
    callbacks.set(id, callback);
    return id;
  },
  cancelAnimationFrame(id) {
    callbacks.delete(id);
  },
  scrollLines(amount) {
    scrolled.push(amount);
  },
  refreshSelection() {
    refreshes += 1;
  },
  isActive: () => true,
});

scroller.setAmount(-2);
assert.equal(callbacks.size, 1);
const firstFrame = callbacks.keys().next().value;
const firstCallback = callbacks.get(firstFrame);
callbacks.delete(firstFrame);
firstCallback();
assert.deepEqual(scrolled, [-2]);
assert.equal(refreshes, 1);
assert.equal(callbacks.size, 1);
scroller.setAmount(0);
assert.equal(callbacks.size, 0);
assert.deepEqual(scrolled, [-2]);

console.log("terminal selection interaction behavior: OK");
