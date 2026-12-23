import { obRun } from "./obsidian-cli.ts";

export const installMemoryClipboard = (vaultId: string): Promise<void> =>
  obRun(vaultId, ({ app }) => {
    if (window.__ztMemoryClipboard) return;
    let store = { text: "", html: "" };
    window.__ztMemoryClipboard = {
      readText: () => store.text,
      readHTML: () => store.html,
      writeText: (text) => {
        store = { text, html: "" };
      },
      clear: () => {
        store = { text: "", html: "" };
      },
    };
    const install = (win: Window & typeof globalThis) => {
      const focused = () => {
        if (!win.document.hasFocus())
          throw new win.DOMException(
            "Document is not focused.",
            "NotAllowedError",
          );
      };
      win.navigator.clipboard.readText = async () => store.text;
      win.navigator.clipboard.writeText = async (text) => {
        focused();
        store = { text, html: "" };
      };
      win.navigator.clipboard.write = async (items) => {
        focused();
        const read = async (item: ClipboardItem, type: string) =>
          item.types.includes(type) ? (await item.getType(type)).text() : "";
        const [item] = items;
        store = item
          ? {
              text: await read(item, "text/plain"),
              html: await read(item, "text/html"),
            }
          : { text: "", html: "" };
      };
      win.navigator.clipboard.read = async () => {
        const types: Record<string, Blob> = {};
        if (store.text)
          types["text/plain"] = new win.Blob([store.text], {
            type: "text/plain",
          });
        if (store.html)
          types["text/html"] = new win.Blob([store.html], {
            type: "text/html",
          });
        return Object.keys(types).length > 0
          ? [new win.ClipboardItem(types)]
          : [];
      };
    };
    install(window);
    const covered = new WeakSet<Window>([window]);
    const cover = (win: Window | null | undefined) => {
      if (!win || covered.has(win)) return;
      covered.add(win);
      install(win as Window & typeof globalThis);
    };
    app.workspace.iterateAllLeaves((leaf) => cover(leaf.getContainer().win));
    app.workspace.on("window-open", (_workspaceWindow, win) => cover(win));
    // No workspace event announces the settings window.
    const { setting } = app;
    const open = setting.open.bind(setting);
    setting.open = () => {
      open();
      cover(setting.getPopoutWindow());
    };
    cover(setting.getPopoutWindow());
  });

export interface MemoryClipboard {
  readText(): string;
  readHTML(): string;
  writeText(text: string): void;
  clear(): void;
}

declare global {
  interface Window {
    __ztMemoryClipboard?: MemoryClipboard;
  }
}
