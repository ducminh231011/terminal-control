export type TerminalTextareaLike = {
  value: string;
  setAttribute: (name: string, value: string) => void;
  addEventListener: (type: string, listener: () => void) => void;
  removeEventListener: (type: string, listener: () => void) => void;
};

type Schedule = (callback: () => void) => unknown;

export function configureTerminalTextarea(
  textarea: TerminalTextareaLike,
  screenReaderMode: boolean,
  schedule: Schedule = (callback) => window.setTimeout(callback, 0),
): () => void {
  textarea.setAttribute("autocorrect", "off");
  textarea.setAttribute("autocapitalize", "off");
  textarea.setAttribute("spellcheck", "false");
  textarea.setAttribute("autocomplete", "off");

  let composing = false;

  const scheduleClear = () => {
    if (screenReaderMode) return;
    const valueAtCompositionEnd = textarea.value;
    schedule(() => {
      if (textarea.value === valueAtCompositionEnd) textarea.value = "";
    });
  };

  const onCompositionStart = () => {
    composing = true;
  };
  const onCompositionEnd = () => {
    composing = false;
    scheduleClear();
  };
  const onKeyUp = () => {
    if (!composing) scheduleClear();
  };

  textarea.addEventListener("compositionstart", onCompositionStart);
  textarea.addEventListener("compositionend", onCompositionEnd);
  textarea.addEventListener("keyup", onKeyUp);
  return () => {
    textarea.removeEventListener("compositionstart", onCompositionStart);
    textarea.removeEventListener("compositionend", onCompositionEnd);
    textarea.removeEventListener("keyup", onKeyUp);
  };
}
