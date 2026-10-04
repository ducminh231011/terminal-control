export type KeyboardEventLike = {
  key?: string;
  code?: string;
  keyCode?: number;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  getModifierState?: (keyArg: string) => boolean;
};

type TerminalInputEmitter = (data: string) => void;

const BACKWARD_WORD_DELETE_SEQUENCE = "\x1b\x7f";

// Traditional terminal input has no portable Ctrl+Backspace sequence; Fish's native Alt+Backspace word-delete path is ESC+DEL.
export function sendBackwardWordDelete(emit: TerminalInputEmitter): void {
  emit(BACKWARD_WORD_DELETE_SEQUENCE);
}

export function isCtrlBackspace(event: KeyboardEventLike): boolean {
  const isBackspace = event.key === "Backspace" || event.code === "Backspace" || event.keyCode === 8;
  const isControlDown = event.ctrlKey || event.getModifierState?.("Control") === true;
  return isBackspace && isControlDown && !event.altKey && !event.metaKey;
}
