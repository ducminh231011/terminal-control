export type SelectionInteractionState =
  | "LIVE_BOTTOM"
  | "SCROLLED_HISTORY"
  | "SELECTING"
  | "SELECTING_AUTOSCROLL_UP"
  | "SELECTING_AUTOSCROLL_DOWN"
  | "SELECTION_HELD"
  | "COPYING";

export type SelectionEdgeDirection = "up" | "down" | null;

type SelectionInteractionEvent =
  | { type: "wheel"; direction: "up" | "down" }
  | { type: "mousedown" }
  | { type: "edge"; direction: SelectionEdgeDirection }
  | { type: "mouseup"; hasSelection: boolean; atLatest: boolean }
  | { type: "copy-start" }
  | { type: "copy-end"; hasSelection: boolean; atLatest: boolean }
  | { type: "latest" };

export type SelectionBounds = { top: number; bottom: number };

export function getSelectionEdgeScrollAmount(pointerY: number, bounds: SelectionBounds, lineHeight: number): number {
  const safeLineHeight = Math.max(1, lineHeight);
  const edgeZone = Math.min(48, Math.max(12, safeLineHeight * 1.5));
  if (pointerY <= bounds.top + edgeZone) {
    const distance = pointerY - bounds.top;
    const speed = Math.min(4, Math.max(1, Math.ceil((edgeZone - distance) / safeLineHeight)));
    return -speed;
  }
  if (pointerY >= bounds.bottom - edgeZone) {
    const distance = bounds.bottom - pointerY;
    const speed = Math.min(4, Math.max(1, Math.ceil((edgeZone - distance) / safeLineHeight)));
    return speed;
  }
  return 0;
}

export function transitionSelectionInteraction(
  state: SelectionInteractionState,
  event: SelectionInteractionEvent,
): SelectionInteractionState {
  if (event.type === "latest") return "LIVE_BOTTOM";
  if (event.type === "wheel") return event.direction === "up" ? "SCROLLED_HISTORY" : state;
  if (event.type === "mousedown") return "SELECTING";
  if (event.type === "edge") {
    if (event.direction === "up") return "SELECTING_AUTOSCROLL_UP";
    if (event.direction === "down") return "SELECTING_AUTOSCROLL_DOWN";
    return "SELECTING";
  }
  if (event.type === "mouseup") return event.hasSelection ? "SELECTION_HELD" : event.atLatest ? "LIVE_BOTTOM" : "SCROLLED_HISTORY";
  if (event.type === "copy-start") return state === "SELECTION_HELD" ? "COPYING" : state;
  if (event.type === "copy-end") return event.hasSelection ? "SELECTION_HELD" : event.atLatest ? "LIVE_BOTTOM" : "SCROLLED_HISTORY";
  return state;
}

export function shouldFollowTerminalOutput(followOutput: boolean, selecting: boolean, hasSelection: boolean): boolean {
  return followOutput && !selecting && !hasSelection;
}

type SelectionAutoScrollDriver = {
  requestAnimationFrame: (callback: () => void) => number;
  cancelAnimationFrame: (id: number) => void;
  scrollLines: (amount: number) => void;
  refreshSelection: () => void;
  isActive: () => boolean;
};

export function createSelectionAutoScroller(driver: SelectionAutoScrollDriver) {
  let amount = 0;
  let frame: number | undefined;

  const stop = () => {
    amount = 0;
    if (frame !== undefined) {
      driver.cancelAnimationFrame(frame);
      frame = undefined;
    }
  };

  const tick = () => {
    frame = undefined;
    if (!amount || !driver.isActive()) return;
    driver.scrollLines(amount);
    driver.refreshSelection();
    if (frame === undefined && amount && driver.isActive()) frame = driver.requestAnimationFrame(tick);
  };

  const setAmount = (nextAmount: number) => {
    amount = nextAmount;
    if (!amount) {
      stop();
      return;
    }
    if (frame === undefined) frame = driver.requestAnimationFrame(tick);
  };

  return { setAmount, stop };
}
