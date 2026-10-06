import assert from "node:assert/strict";
import fs from "node:fs";
import WebSocket from "../web/node_modules/ws/index.js";

const baseUrl = process.env.CONTROLWEB_URL ?? "http://127.0.0.1:45217/terminal/";
const bidiUrl = process.env.CONTROLWEB_BIDI_URL ?? "ws://127.0.0.1:9222/session";
const authToken = process.env.WEBTERM_AUTH_TOKEN ?? fs.readFileSync(new URL("../.env", import.meta.url), "utf8").match(/^WEBTERM_AUTH_TOKEN=(.*)$/m)?.[1]?.trim();
if (!authToken) throw new Error("WEBTERM_AUTH_TOKEN is required");

const browser = new WebSocket(bidiUrl);
await new Promise((resolve, reject) => { browser.once("open", resolve); browser.once("error", reject); });
let nextId = 0;
const pending = new Map();
browser.on("message", (data) => {
  const message = JSON.parse(data);
  if (message.id && pending.has(message.id)) {
    pending.get(message.id)(message);
    pending.delete(message.id);
  }
});
const command = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++nextId;
  pending.set(id, (message) => message.error ? reject(new Error(JSON.stringify(message.error))) : resolve(message.result));
  browser.send(JSON.stringify({ id, method, params }));
});
const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
await command("session.new", { capabilities: { alwaysMatch: {} } });
const context = (await command("browsingContext.create", { type: "tab" })).context;
const evaluate = async (expression) => (await command("script.evaluate", {
  target: { context }, expression, awaitPromise: true, resultOwnership: "root",
})).result?.value;
const evaluateJson = async (expression) => JSON.parse(await evaluate(`(async () => JSON.stringify(await (${expression})))()`));
const perform = (actions) => command("input.performActions", { context, actions });
const typeText = async (text) => {
  const actions = [...text].flatMap((value) => [{ type: "keyDown", value }, { type: "keyUp", value }]);
  actions.push({ type: "keyDown", value: "\uE007" }, { type: "keyUp", value: "\uE007" });
  await perform([{ type: "key", id: "keyboard", actions }]);
};
const screenText = () => evaluateJson("document.querySelector('.xterm-screen')?.innerText ?? ''");
const selectionNodes = () => evaluateJson("document.querySelectorAll('.xterm-selection').length");

try {
  await command("browsingContext.navigate", { context, url: baseUrl, wait: "complete" });
  await sleep(250);
  await evaluate(`fetch('/terminal/api/auth', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: ${JSON.stringify(authToken)} }) })`);
  await command("browsingContext.reload", { context, wait: "complete" });
  await sleep(1000);
  await evaluate("document.querySelector('button.new-button')?.click()");
  await sleep(1800);
  assert.equal(await evaluateJson("Boolean(document.querySelector('.xterm-screen'))"), true, "terminal DOM did not mount");
  await evaluate("document.querySelector('.xterm-helper-textarea')?.focus()");
  await typeText("seq 1 1000");
  await sleep(1200);

  const rect = await evaluateJson("document.querySelector('.xterm-screen').getBoundingClientRect().toJSON()");
  const bottomText = await screenText();
  await perform([{ type: "wheel", id: "history-wheel", actions: [{ type: "scroll", x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2), deltaX: 0, deltaY: -1500, duration: 400 }] }]);
  await sleep(700);
  const historyText = await screenText();
  assert.notEqual(historyText, bottomText, "wheel did not move the real terminal into history");

  const startX = Math.round(rect.x + rect.width * 0.2);
  const startY = Math.round(rect.y + rect.height * 0.55);
  const topY = Math.round(rect.y + 2);
  const endX = Math.round(rect.x + rect.width * 0.7);
  await perform([{ type: "pointer", id: "selection-mouse", parameters: { pointerType: "mouse" }, actions: [
    { type: "pointerMove", x: startX, y: startY },
    { type: "pointerDown", button: 0 },
    { type: "pointerMove", x: endX, y: topY, duration: 500 },
  ] }]);
  const beforeEdgeHold = await screenText();
  await sleep(1200);
  const afterEdgeHold = await screenText();
  assert.notEqual(afterEdgeHold, beforeEdgeHold, "holding at the top edge did not scroll the real terminal");

  const beforeWheelSelection = await screenText();
  await perform([{ type: "wheel", id: "selection-wheel", actions: [{ type: "scroll", x: endX, y: topY, deltaX: 0, deltaY: -900, duration: 300 }] }]);
  await sleep(500);
  const afterWheelSelection = await screenText();
  assert.notEqual(afterWheelSelection, beforeWheelSelection, "wheel during active selection did not move history");
  assert.ok(await selectionNodes() > 0, "active xterm selection was lost while scrolling");

  await perform([{ type: "pointer", id: "selection-mouse", parameters: { pointerType: "mouse" }, actions: [{ type: "pointerUp", button: 0 }] }]);
  await sleep(100);
  assert.ok(await selectionNodes() > 0, "selection did not remain after mouseup");

  const heldHistoryText = await screenText();
  await evaluate("document.querySelector('.xterm-helper-textarea')?.focus()");
  await typeText("printf NEW_OUTPUT_MARKER");
  await sleep(500);
  assert.equal(await screenText(), heldHistoryText, "incoming output moved the held historical viewport");
  await evaluate("document.querySelector('.latest-button')?.click()");
  await sleep(700);
  assert.match(await screenText(), /NEW_OUTPUT_MARKER|╰─❯/, "Jump to latest did not restore the live terminal");
  console.log("real browser terminal selection regression: OK");
} finally {
  await command("browsingContext.close", { context }).catch(() => undefined);
  browser.close();
}
