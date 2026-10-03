import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { configureTerminalTextarea } from "../web/src/mobileInput.ts";
import { getVisualViewportMetrics } from "../web/src/mobileViewport.ts";

const attributes = new Map();
const makeTextarea = () => {
  const listeners = new Map();
  return {
    value: "",
    listeners,
    setAttribute(name, value) {
      attributes.set(name, value);
    },
    addEventListener(name, listener) {
      listeners.set(name, listener);
    },
    removeEventListener(name, listener) {
      if (listeners.get(name) === listener) listeners.delete(name);
    },
  };
};
const textarea = makeTextarea();

const scheduled = [];
const cleanup = configureTerminalTextarea(textarea, false, (callback) => {
  scheduled.push(callback);
});

assert.equal(attributes.get("autocorrect"), "off");
assert.equal(attributes.get("autocapitalize"), "off");
assert.equal(attributes.get("spellcheck"), "false");
assert.equal(attributes.get("autocomplete"), "off");

textarea.value = "e";
textarea.listeners.get("compositionend")();
assert.equal(textarea.value, "e");
scheduled.shift()();
assert.equal(textarea.value, "");

textarea.value = "e";
textarea.listeners.get("compositionend")();
textarea.value = "new-composition";
scheduled.shift()();
assert.equal(textarea.value, "new-composition");

textarea.value = "ordinary-key";
textarea.listeners.get("keyup")();
scheduled.shift()();
assert.equal(textarea.value, "");

textarea.value = "composing";
textarea.listeners.get("compositionstart")();
textarea.listeners.get("keyup")();
assert.equal(scheduled.length, 0);
textarea.listeners.get("compositionend")();
scheduled.shift()();
assert.equal(textarea.value, "");

cleanup();
assert.equal(textarea.listeners.has("compositionstart"), false);
assert.equal(textarea.listeners.has("compositionend"), false);
assert.equal(textarea.listeners.has("keyup"), false);

const screenReaderTextarea = makeTextarea();
screenReaderTextarea.value = "e";
const screenReaderScheduled = [];
configureTerminalTextarea(screenReaderTextarea, true, (callback) => screenReaderScheduled.push(callback));
screenReaderTextarea.listeners.get("compositionend")();
screenReaderTextarea.listeners.get("keyup")();
assert.equal(screenReaderScheduled.length, 0);

assert.deepEqual(getVisualViewportMetrics({ height: 480, width: 400, offsetTop: 24 }, 400, 895), {
  height: 480,
  width: 400,
  offsetTop: 24,
  bottom: 504,
});
assert.deepEqual(getVisualViewportMetrics({ height: Number.NaN, width: 0, offsetTop: -4 }, 360, 740), {
  height: 740,
  width: 360,
  offsetTop: 0,
  bottom: 740,
});

const appSource = readFileSync(new URL("../web/src/App.tsx", import.meta.url), "utf8");
assert.equal((appSource.match(/terminal\.onData\(/g) ?? []).length, 1);
assert.equal((appSource.match(/terminal\.textarea\.addEventListener\("(?:input|beforeinput|composition)/g) ?? []).length, 0);

console.log("mobile keyboard/input helpers: OK");
