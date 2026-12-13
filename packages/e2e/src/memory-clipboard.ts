import { obRun } from "./obsidian-cli.ts";

export const installMemoryClipboard = (vaultId: string): Promise<void> =>
  obRun(vaultId, ({ app }) => {
    if (window.__ztMemoryClipboard) return;
    window.__ztMemoryClipboard = true;
    const { clipboard, nativeImage } =
      require("electron") as typeof import("electron");
    const empty = () => ({
      text: "",
      html: "",
      rtf: "",
      image: nativeImage.createEmpty(),
      bookmark: { title: "", url: "" },
    });
    let store = empty();
    Object.assign(clipboard, {
      readText: () => store.text,
      writeText: (text: string) => {
        store = { ...empty(), text: text };
      },
      readHTML: () => store.html,
      readRTF: () => store.rtf,
      readImage: () => store.image,
      readBookmark: () => ({ ...store.bookmark }),
      write: (data: import("electron").Data) => {
        store = {
          text: data.text ?? "",
          html: data.html ?? "",
          rtf: data.rtf ?? "",
          image: data.image ?? nativeImage.createEmpty(),
          bookmark:
            data.bookmark === undefined
              ? { title: "", url: "" }
              : { title: data.bookmark, url: data.text ?? "" },
        };
      },
      clear: () => {
        store = empty();
      },
    });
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
        clipboard.writeText(text);
      };
      win.navigator.clipboard.write = async (items) => {
        focused();
        const read = async (item: ClipboardItem, type: string) =>
          item.types.includes(type) ? (await item.getType(type)).text() : "";
        const [item] = items;
        clipboard.write(
          item
            ? {
                text: await read(item, "text/plain"),
                html: await read(item, "text/html"),
              }
            : {},
        );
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
    // Weak, so that a closed pop-out goes; and no wrapper of window.open, which
    // would keep the wrapper of the plugin that wrapped it before.
    const covered = new WeakSet<Window>([window]);
    const cover = (win: Window | null | undefined) => {
      if (!win || covered.has(win)) return;
      covered.add(win);
      install(win as Window & typeof globalThis);
    };
    app.workspace.iterateAllLeaves((leaf) => cover(leaf.getContainer().win));
    app.workspace.on("window-open", (_workspaceWindow, win) => cover(win));
    // No workspace event announces the settings window: Obsidian sets this field
    // when it opens one.
    let popout: unknown = Reflect.get(app.setting, "popout");
    Reflect.defineProperty(app.setting, "popout", {
      configurable: true,
      get: () => popout,
      set: (next: { readonly win?: Window } | null) => {
        popout = next;
        cover(next?.win);
      },
    });
    cover(app.setting.getPopoutWindow());
  });

declare global {
  interface Window {
    __ztMemoryClipboard?: boolean;
  }
}
