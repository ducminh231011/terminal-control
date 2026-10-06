import assert from "node:assert/strict";
import { copyTextToClipboard, isTerminalCopyShortcut } from "../web/src/terminalClipboard.ts";

const event = (overrides = {}) => ({
  key: "c",
  code: "KeyC",
  keyCode: 67,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  metaKey: false,
  ...overrides,
});

assert.equal(isTerminalCopyShortcut(event({ ctrlKey: true, shiftKey: true }), false), true);
assert.equal(isTerminalCopyShortcut(event({ ctrlKey: true }), false), false);
assert.equal(isTerminalCopyShortcut(event({ ctrlKey: true, shiftKey: true, key: "v", code: "KeyV", keyCode: 86 }), false), false);
assert.equal(isTerminalCopyShortcut(event({ ctrlKey: true, shiftKey: true, key: "Backspace", code: "Backspace", keyCode: 8 }), false), false);
assert.equal(isTerminalCopyShortcut(event({ shiftKey: true }), false), false);
assert.equal(isTerminalCopyShortcut(event({ metaKey: true }), true), true);
assert.equal(isTerminalCopyShortcut(event({ metaKey: true }), false), false);

let clipboardCalls = 0;
const clipboardFailure = {
  writeText: async () => {
    clipboardCalls += 1;
    throw new Error("clipboard unavailable");
  },
};
let copiedValue = "";
let removed = false;
const fallbackDocument = {
  body: {
    appendChild(element) {
      element.ownerDocument = fallbackDocument;
    },
    removeChild() {
      removed = true;
    },
  },
  createElement() {
    return {
      value: "",
      style: {},
      setAttribute() {},
      select() {},
    };
  },
  execCommand(command) {
    assert.equal(command, "copy");
    copiedValue = this.body.lastElementChild?.value ?? "";
    return true;
  },
};
fallbackDocument.body.appendChild = (element) => {
  fallbackDocument.body.lastElementChild = element;
};

assert.equal(await copyTextToClipboard("selected text", clipboardFailure, fallbackDocument), true);
assert.equal(clipboardCalls, 1);
assert.equal(copiedValue, "selected text");
assert.equal(removed, true);
assert.equal(await copyTextToClipboard("", clipboardFailure, fallbackDocument), false);

console.log("terminal copy behavior: OK");
