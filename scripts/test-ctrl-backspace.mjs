import assert from "node:assert/strict";
import { isCtrlBackspace, sendBackwardWordDelete } from "../web/src/terminalKeyboard.ts";

let emitted = "";
sendBackwardWordDelete((data) => { emitted += data; });
assert.equal(emitted, "\x1b\x7f");
assert.equal(isCtrlBackspace({ key: "Backspace", keyCode: 8, ctrlKey: true, altKey: false, metaKey: false }), true);
assert.equal(isCtrlBackspace({ key: "Delete", code: "Backspace", keyCode: 0, ctrlKey: false, altKey: false, metaKey: false, getModifierState: (key) => key === "Control" }), true);
assert.equal(isCtrlBackspace({ key: "Backspace", keyCode: 8, ctrlKey: false, altKey: false, metaKey: false }), false);
assert.equal(isCtrlBackspace({ key: "Backspace", keyCode: 8, ctrlKey: true, altKey: true, metaKey: false }), false);
assert.equal(isCtrlBackspace({ key: "Unknown", keyCode: 8, ctrlKey: true, altKey: false, metaKey: false }), true);
assert.equal(isCtrlBackspace({ key: "Delete", keyCode: 46, ctrlKey: true, altKey: false, metaKey: false }), false);

console.log("Ctrl+Backspace keyboard mapping: OK");
