export type TerminalCopyKeyboardEvent = {
  key?: string;
  code?: string;
  keyCode?: number;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
};

type ClipboardWriter = {
  writeText: (text: string) => Promise<void>;
};

type ClipboardTextarea = {
  value: string;
  style: { [key: string]: string };
  setAttribute: (name: string, value: string) => void;
  select: () => void;
};

type ClipboardDocument = {
  body: {
    appendChild: (element: ClipboardTextarea) => void;
    removeChild: (element: ClipboardTextarea) => void;
  };
  createElement: (tagName: string) => ClipboardTextarea;
  execCommand?: (command: string) => boolean;
};

export function isTerminalCopyShortcut(event: TerminalCopyKeyboardEvent, isMac: boolean): boolean {
  const isC = event.key?.toLowerCase() === "c" || event.code === "KeyC" || event.keyCode === 67;
  if (!isC || event.altKey) return false;
  if (isMac) return event.metaKey && !event.ctrlKey && !event.shiftKey;
  return event.ctrlKey && event.shiftKey && !event.metaKey;
}

export async function copyTextToClipboard(
  text: string,
  clipboard: ClipboardWriter | undefined = typeof navigator === "undefined" ? undefined : navigator.clipboard,
  documentRef: ClipboardDocument | undefined = typeof document === "undefined" ? undefined : document as unknown as ClipboardDocument,
): Promise<boolean> {
  if (!text) return false;
  if (clipboard) {
    try {
      await clipboard.writeText(text);
      return true;
    } catch {
    }
  }
  if (!documentRef?.body || !documentRef.createElement || !documentRef.execCommand) return false;

  const textarea = documentRef.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "true");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  documentRef.body.appendChild(textarea);
  try {
    textarea.select();
    return documentRef.execCommand("copy");
  } catch {
    return false;
  } finally {
    documentRef.body.removeChild(textarea);
  }
}
