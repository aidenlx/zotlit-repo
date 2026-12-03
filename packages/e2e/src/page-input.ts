export function createPageInput() {
  interface WebContents {
    sendInputEvent(event: object): void;
  }
  interface Debugger {
    sendCommand(method: string, params: object): Promise<unknown>;
  }
  interface KeyOptions {
    modifiers?: string[];
    char?: boolean;
    win?: Window;
  }
  type ImeForm = "flag" | "keyCode" | "both";

  const legacyKeyCodes: Record<string, number | undefined> = {
    Enter: 13,
    Escape: 27,
  };
  const imeProcessKeyCode = 229;

  function windowOf(target: EventTarget): Window & typeof globalThis {
    const doc =
      "document" in target
        ? (target as Window).document
        : ((target as Node).ownerDocument ?? (target as Document));
    return doc.defaultView as Window & typeof globalThis;
  }

  function keydown(
    target: EventTarget,
    key: string,
    init: KeyboardEventInit = {},
  ): boolean {
    const Keyboard = windowOf(target).KeyboardEvent;
    return target.dispatchEvent(
      new Keyboard("keydown", { key, bubbles: true, ...init }),
    );
  }

  function legacyKeydown(
    target: EventTarget,
    key: string,
    init: KeyboardEventInit = {},
  ): boolean {
    const code = legacyKeyCodes[key];
    return keydown(target, key, {
      code: key,
      ...(code === undefined ? {} : { keyCode: code, which: code }),
      ...init,
    });
  }

  function imeKeydown(
    target: EventTarget,
    key: string,
    options: KeyboardEventInit & { form: ImeForm },
  ): boolean {
    const { form, ...init } = options;
    return keydown(target, key, {
      ...(form === "keyCode" ? {} : { isComposing: true }),
      ...(form === "flag" ? {} : { keyCode: imeProcessKeyCode }),
      ...init,
    });
  }

  function composing(event: KeyboardEvent): boolean {
    return event.isComposing;
  }

  function insertText(doc: Document, text: string): boolean {
    return doc.execCommand("insertText", false, text);
  }

  function replaceText(doc: Document, text: string): boolean {
    doc.execCommand("selectAll");
    return insertText(doc, text);
  }

  function webContentsOf(win: Window | undefined): WebContents {
    if (win === undefined)
      return (
        require("@electron/remote") as {
          getCurrentWebContents(): WebContents;
        }
      ).getCurrentWebContents();
    return (win as Window & { electronWindow: { webContents: WebContents } })
      .electronWindow.webContents;
  }

  function sendKey(keyCode: string, options: KeyOptions = {}): void {
    const { modifiers, char = false, win } = options;
    const contents = webContentsOf(win);
    const press = (type: string) =>
      contents.sendInputEvent({
        type,
        keyCode,
        ...(modifiers === undefined ? {} : { modifiers }),
      });
    press("keyDown");
    if (char) press("char");
    press("keyUp");
  }

  async function pressCdpKey(
    cdp: Debugger,
    key: string,
    code: number,
  ): Promise<void> {
    await cdp.sendCommand("Input.dispatchKeyEvent", {
      type: "keyDown",
      key,
      code: key,
      windowsVirtualKeyCode: code,
    });
    await cdp.sendCommand("Input.dispatchKeyEvent", {
      type: "keyUp",
      key,
      code: key,
      windowsVirtualKeyCode: code,
    });
  }

  async function composeThenEscape(cdp: Debugger, text: string): Promise<void> {
    await compose(cdp, text);
    const escape = { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 };
    await cdp.sendCommand("Input.dispatchKeyEvent", {
      type: "rawKeyDown",
      ...escape,
    });
    await cdp.sendCommand("Input.dispatchKeyEvent", {
      type: "keyUp",
      ...escape,
    });
  }

  async function compose(cdp: Debugger, text: string): Promise<void> {
    await cdp.sendCommand("Input.imeSetComposition", {
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
    });
  }

  async function endComposition(cdp: Debugger, text = ""): Promise<void> {
    await cdp.sendCommand("Input.insertText", { text });
  }

  return {
    keydown,
    legacyKeydown,
    imeKeydown,
    composing,
    insertText,
    replaceText,
    sendKey,
    pressCdpKey,
    composeThenEscape,
    compose,
    endComposition,
  };
}
