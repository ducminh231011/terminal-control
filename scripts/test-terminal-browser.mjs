import assert from "node:assert/strict";
import fs from "node:fs";
import WebSocket from "../web/node_modules/ws/index.js";

const baseUrl = process.env.CONTROLWEB_URL ?? "http://127.0.0.1:45217/terminal/";
const webUrl = new URL(baseUrl);
const bidiUrl = process.env.CONTROLWEB_BIDI_URL ?? "ws://127.0.0.1:9222/session";
const authToken = process.env.WEBTERM_AUTH_TOKEN ?? fs.readFileSync(new URL("../.env", import.meta.url), "utf8").match(/^WEBTERM_AUTH_TOKEN=(.*)$/m)?.[1]?.trim();
if (!authToken) throw new Error("WEBTERM_AUTH_TOKEN is required");
const cookie = `controlweb_session=${encodeURIComponent(authToken)}`;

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
const screenRows = () => evaluateJson("(document.querySelector('.xterm-rows')?.innerText ?? '').split('\\n')");
const selectionNodes = () => evaluateJson("document.querySelectorAll('.xterm-selection').length");
const selectionState = () => evaluateJson(`(() => {
  const container = document.querySelector('.terminal-container');
  return {
    hasSelection: container?.dataset.hasSelection === 'true',
    selectionLength: Number(container?.dataset.selectionLength ?? 0),
  };
})()`);
const viewportScrollTop = () => evaluateJson("document.querySelector('.xterm-viewport')?.scrollTop ?? 0");
const shellQuote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
const sendExternalInput = (sessionId, text) => new Promise((resolve, reject) => {
  const socket = new WebSocket(`${webUrl.protocol === "https:" ? "wss" : "ws"}://${webUrl.host}/ws/sessions/${sessionId}`, {
    headers: { Cookie: cookie, Origin: webUrl.origin },
  });
  const marker = `CONTROLWEB_BROWSER_OUTPUT_${Date.now()}_${Math.random().toString(36).slice(2)}=`;
  let output = "";
  let settled = false;
  const timeout = setTimeout(() => finish(new Error("external terminal input timed out")), 8000);
  const finish = (error) => {
    if (settled) return;
    settled = true;
    clearTimeout(timeout);
    socket.terminate();
    if (error) reject(error);
    else resolve(marker);
  };
  socket.on("open", () => socket.send(JSON.stringify({ type: "open", cols: 120, rows: 40 })));
  socket.on("message", (raw) => {
    const frame = JSON.parse(raw.toString());
    if (frame.type === "error") {
      finish(new Error(frame.message ?? "external terminal input failed"));
      return;
    }
    if (frame.type === "attached") {
      const command = `printf '%s%s\\n' ${shellQuote(marker)} ${shellQuote(text)}`;
      socket.send(JSON.stringify({ type: "input", data: Buffer.from(command).toString("base64") }));
      return;
    }
    if (frame.type !== "data") return;
    output += Buffer.from(frame.data, "base64").toString();
    if (!output.includes(marker)) return;
    socket.send(JSON.stringify({ type: "detach" }));
    finish();
  });
  socket.on("error", finish);
});

let createdSessionId;
try {
  await command("browsingContext.navigate", { context, url: baseUrl, wait: "complete" });
  await sleep(250);
  await evaluate(`fetch('/terminal/api/auth', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: ${JSON.stringify(authToken)} }) })`);
  await command("browsingContext.reload", { context, wait: "complete" });
  await sleep(1000);
  const sessionsBefore = await evaluateJson("fetch('/terminal/api/sessions').then((response) => response.json())");
  await evaluate("document.querySelector('button.new-button')?.click()");
  await sleep(1800);
  const createdSession = await evaluateJson(`(async () => {
    const sessions = await (await fetch('/terminal/api/sessions')).json();
    const previous = new Set(${JSON.stringify(sessionsBefore.map((session) => session.id))});
    return sessions.find((session) => !previous.has(session.id));
  })()`);
  assert.ok(createdSession?.id, "browser test did not identify its managed session");
  createdSessionId = createdSession.id;
  assert.equal(await evaluateJson("Boolean(document.querySelector('.xterm-screen'))"), true, "terminal DOM did not mount");
  await evaluate("document.querySelector('.xterm-helper-textarea')?.focus()");
  await typeText("seq 1 1000");
  await sleep(1200);

  const rect = await evaluateJson("document.querySelector('.xterm-screen').getBoundingClientRect().toJSON()");
  const bottomText = await screenText();
  const bottomViewport = await viewportScrollTop();
  await perform([{ type: "wheel", id: "history-wheel", actions: [{ type: "scroll", x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2), deltaX: 0, deltaY: -1500, duration: 400 }] }]);
  await sleep(700);
  const historyText = await screenText();
  const historyViewport = await viewportScrollTop();
  assert.notEqual(historyText, bottomText, "wheel did not move the real terminal into history");
  assert.notEqual(historyViewport, bottomViewport, "wheel did not move the actual xterm viewport");
  const numericHistoryRows = (await screenRows()).filter((row) => /^\s*\d+\s*$/.test(row));
  assert.ok(numericHistoryRows.length > 5, "history screen did not contain the generated numeric output");
  assert.ok(numericHistoryRows.every((row) => row === row.trim()), `captured screen lines were horizontally displaced: ${numericHistoryRows.slice(0, 8).join(" | ")}`);

  const startX = Math.round(rect.x + rect.width * 0.2);
  const startY = Math.round(rect.y + rect.height * 0.55);
  const topY = Math.round(rect.y + 2);
  const middleY = Math.round(rect.y + rect.height * 0.5);
  const endX = Math.round(rect.x + rect.width * 0.7);
  await perform([{ type: "pointer", id: "selection-mouse", parameters: { pointerType: "mouse" }, actions: [
    { type: "pointerMove", x: startX, y: startY },
    { type: "pointerDown", button: 0 },
    { type: "pointerMove", x: endX, y: topY, duration: 500 },
  ] }]);
  const beforeEdgeHold = await screenText();
  const edgeViewportSamples = [];
  for (let sample = 0; sample < 4; sample += 1) {
    edgeViewportSamples.push(await viewportScrollTop());
    await sleep(300);
  }
  const afterEdgeHold = await screenText();
  assert.notEqual(afterEdgeHold, beforeEdgeHold, "holding at the top edge did not scroll the real terminal");
  assert.ok(new Set(edgeViewportSamples).size > 1, `edge hold did not repeatedly move the actual xterm viewport: ${edgeViewportSamples.join(",")}`);

  await perform([{ type: "pointer", id: "selection-mouse", parameters: { pointerType: "mouse" }, actions: [
    { type: "pointerMove", x: endX, y: middleY, duration: 200 },
  ] }]);
  await sleep(200);
  const beforeWheelSelectionState = await selectionState();
  assert.equal(beforeWheelSelectionState.hasSelection, true, "selection was lost before active-selection wheel test");
  assert.ok(beforeWheelSelectionState.selectionLength > 0, "selection length was empty before active-selection wheel test");
  const beforeWheelSelection = await screenText();
  const beforeWheelSelectionViewport = await viewportScrollTop();
  await perform([{ type: "wheel", id: "selection-wheel", actions: [{ type: "scroll", x: endX, y: middleY, deltaX: 0, deltaY: -900, duration: 300 }] }]);
  await sleep(500);
  const afterWheelSelection = await screenText();
  const afterWheelSelectionViewport = await viewportScrollTop();
  assert.notEqual(afterWheelSelection, beforeWheelSelection, "wheel during active selection did not move history");
  assert.notEqual(afterWheelSelectionViewport, beforeWheelSelectionViewport, "wheel during active selection did not move the actual xterm viewport");
  const afterWheelSelectionState = await selectionState();
  assert.equal(afterWheelSelectionState.hasSelection, true, "active xterm selection was lost while scrolling");
  assert.equal(afterWheelSelectionState.selectionLength, beforeWheelSelectionState.selectionLength, "wheel changed the active selection endpoint");

  await perform([{ type: "pointer", id: "selection-mouse", parameters: { pointerType: "mouse" }, actions: [
    { type: "pointerMove", x: Math.round(endX + rect.width * 0.1), y: Math.round(middleY - rect.height * 0.2), duration: 300 },
  ] }]);
  await sleep(300);
  const afterContinueSelectionState = await selectionState();
  assert.equal(afterContinueSelectionState.hasSelection, true, "selection was lost when pointer movement resumed");
  assert.notEqual(afterContinueSelectionState.selectionLength, afterWheelSelectionState.selectionLength, "pointer movement did not continue the active selection");

  await perform([{ type: "pointer", id: "selection-mouse", parameters: { pointerType: "mouse" }, actions: [{ type: "pointerUp", button: 0 }] }]);
  await sleep(100);
  const heldSelectionState = await selectionState();
  assert.equal(heldSelectionState.hasSelection, true, "selection did not remain after mouseup");
  assert.ok(heldSelectionState.selectionLength > 0, "selection length was empty after mouseup");
  assert.ok(await selectionNodes() > 0, "selection highlight did not remain after mouseup");
  const releasedViewport = await viewportScrollTop();
  await sleep(200);
  assert.equal(await viewportScrollTop(), releasedViewport, "viewport kept moving after mouseup");

  const heldHistoryText = await screenText();
  await sendExternalInput(createdSessionId, "NEW_OUTPUT_MARKER");
  await sleep(500);
  assert.equal(await screenText(), heldHistoryText, "incoming output moved the held historical viewport");
  assert.ok(await selectionNodes() > 0, "incoming output cleared the held selection");
  await evaluate("document.querySelector('.latest-button')?.click()");
  await sleep(700);
  assert.match(await screenText(), /NEW_OUTPUT_MARKER|╰─❯/, "Jump to latest did not restore the live terminal");
  console.log("real browser terminal selection regression: OK");
} finally {
  if (createdSessionId) {
    await evaluate(`fetch('/terminal/api/sessions/${createdSessionId}', { method: 'DELETE' })`).catch(() => undefined);
  }
  await command("browsingContext.close", { context }).catch(() => undefined);
  browser.close();
}
