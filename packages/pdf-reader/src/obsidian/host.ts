import type {
  MenuItem,
  PopoverHandle,
  PopoverRequest,
  ReaderHost,
} from "#/core/index.ts";
import type { ReaderLayer } from "#/obsidian/layer.ts";
import type { ElectronWindow } from "#/obsidian/private.ts";
import type { App, ItemView } from "obsidian";
import { Menu, setIcon, TExternalFile } from "obsidian";

import { BackStep } from "@zotlit/obsidian-kit/back-step.ts";
import { showMenuAtButton } from "@zotlit/obsidian-kit/menu.ts";
import { BaseNotice } from "@zotlit/obsidian-kit/notice.ts";
import { PinnedHoverPopover } from "@zotlit/obsidian-kit/pinned-hover-popover.ts";
import type { WordCutter } from "@zotlit/pdf-structure";
import type { ShownPdf } from "@zotlit/reader-api";
import {
  escapeLinkText,
  markdownLink,
  wikilinkAlias,
} from "@zotlit/shared/passage-label";

import { readPlace } from "#/core/persist/position.ts";
import { withPlace } from "#/obsidian/history.ts";
import { hostBars } from "#/obsidian/host-bars.ts";
import { desktopLowerEdge, mobileLowerEdge } from "#/obsidian/lower-edge.ts";
import { showSheet } from "#/obsidian/sheet.ts";
import { hostStorage } from "#/obsidian/storage.ts";

const SECTIONS: Readonly<Record<NonNullable<MenuItem["section"]>, string>> = {
  copy: "clipboard",
  link: "clipboard",
  action: "action",
  view: "view",
  system: "system",
};

/** The Back gesture of Android starts within 30 dp of a side at its default sensitivity; 2 more are a margin. */
const ANDROID_BACK_EDGE = 32;

function isMouseEvent(at: MouseEvent | HTMLElement): at is MouseEvent {
  return "clientX" in at;
}

function showMenu(at: MouseEvent | HTMLElement, items: readonly MenuItem[]) {
  const menu = new Menu();
  for (const entry of items) {
    menu.addItem((item) => {
      item
        .setTitle(entry.title)
        .setSection(SECTIONS[entry.section ?? "action"])
        // Obsidian closes the menu after this call, and an entry can open a menu at the same button.
        .onClick(() => queueMicrotask(() => entry.run()));
      if (entry.icon !== undefined) item.setIcon(entry.icon);
      if (entry.checked !== undefined) item.setChecked(entry.checked);
      if (entry.disabled !== undefined) item.setDisabled(entry.disabled);
    });
  }
  if (isMouseEvent(at)) {
    menu.showAtMouseEvent(at);
    return;
  }
  showMenuAtButton(menu, at, "end");
}

function showPopover(
  app: App,
  { anchor, place, ...content }: PopoverRequest,
): PopoverHandle {
  const popover = new PinnedHoverPopover({
    app,
    parent: { hoverPopover: null },
    anchor,
    ...content,
    classes: ["zpr-popover"],
    placement: place && {
      place: (hoverEl) => {
        // Obsidian's own place and height limit would change the size that is measured here.
        hoverEl.removeAttribute("style");
        const { left, top } = place({
          anchor:
            "rect" in anchor ? anchor.rect() : anchor.getBoundingClientRect(),
          width: hoverEl.offsetWidth,
          height: hoverEl.offsetHeight,
        });
        hoverEl.setCssProps({ left: `${left}px`, top: `${top}px` });
      },
    },
  });
  popover.showNow();
  return {
    reposition: () => popover.position(),
    hide: () => popover.hide(),
  };
}

/** The Android WebView has no dictionary of Chinese words, and this plugin can have one. */
function hanCutter(app: App): WordCutter | undefined {
  const patch = app.plugins.plugins["cm-chs-patch"] as
    | { cut?: WordCutter }
    | undefined;
  return patch?.cut && ((text) => patch.cut!(text));
}

/** Obsidian builds the header of a view once, so an element added there stays. */
export function addListButtonPlace(view: ItemView): HTMLElement | undefined {
  const arrows = view.containerEl.querySelector(".view-header-nav-buttons");
  if (!arrows) return undefined;
  const place = view.containerEl.doc.createElement("div");
  arrows.after(place);
  return place;
}

export function obsidianHost(
  layer: ReaderLayer,
  target: {
    readonly view?: ItemView | null;
    readonly pdf: ShownPdf;
    readonly sourcePath: string | null;
    readonly element: HTMLElement;
  },
): ReaderHost {
  const { app, platform } = layer;
  const { pdf, view } = target;
  const leaf = view?.leaf;
  const vaultFile =
    "file" in pdf && !(pdf.file instanceof TExternalFile) ? pdf.file : null;
  const lowerEdge = platform.isMobile
    ? mobileLowerEdge(target.element)
    : desktopLowerEdge(target.element);
  const phone = platform.isPhone;
  const host: ReaderHost = {
    history: leaf?.getHistoryState
      ? {
          capture: () => {
            const entry = leaf.getHistoryState();
            const page = readPlace(entry.eState.place)?.pageIndex;
            return () => {
              if (page === undefined) return;
              leaf.recordHistory(
                withPlace(
                  entry,
                  layer.t("pdf_reader_page", { page: page + 1 }),
                ),
              );
              // Obsidian skips a duplicate Back entry before it clears Forward.
              const { history } = leaf;
              if (history.forwardHistory.length > 0)
                history.deserialize({
                  backHistory: history.backHistory,
                  forwardHistory: [],
                });
              void app.workspace.requestSaveLayout();
            };
          },
          back: () => void leaf.history.back(),
          arrowVisible: () =>
            Boolean(
              view?.containerEl.querySelector<HTMLElement>(
                ".view-header-nav-buttons > :first-child",
              )?.offsetWidth,
            ),
        }
      : undefined,
    platform: { phone, touchScreen: platform.isMobile },
    paneRect: () =>
      target.element
        .closest(".workspace-leaf-content > .view-content")
        ?.getBoundingClientRect(),
    ...(phone && hostBars(layer, view, lowerEdge)),
    lowerEdge,
    holdBack: (onBack) => {
      if (!platform.isMobile) return () => {};
      const step = new BackStep(app, onBack);
      step.open();
      return () => step.close();
    },
    t: layer.t,
    dateTime: layer.dateTime,
    icon: (element, name) => setIcon(element, name),
    menu: showMenu,
    popover: (request) => showPopover(app, request),
    sheet: (request) => showSheet(app, request),
    findWords: async () =>
      (await import("@zotlit/shared/search-fold")).searchRanges,
    copy: (text) => target.element.win.navigator.clipboard.writeText(text),
    link: (subpath, alias) => {
      if (!vaultFile) {
        const address = layer.addressOf(pdf, subpath);
        return address === null ? null : markdownLink(alias, address);
      }
      const linkOf = (...link: readonly [subpath?: string, alias?: string]) =>
        app.fileManager.generateMarkdownLink(
          vaultFile,
          target.sourcePath ?? "",
          ...link,
        );
      const aliasOf = linkOf().startsWith("[[")
        ? wikilinkAlias
        : escapeLinkText;
      return linkOf(subpath, aliasOf(alias));
    },
    linksPosition: vaultFile !== null,
    openExternal: (url) => {
      target.element.win.open(url);
    },
    storage: hostStorage(app, `${layer.viewType}:`),
    report: layer.report,
    log: layer.log,
    watchTheme: (onChange) => {
      // Obsidian (app.js 1.16.2) copies the body classes, the CSS variables of the body and the style elements to a pop-out window in a MutationObserver of the main window, which runs right after `css-change`.
      const ref = app.workspace.on("css-change", () =>
        queueMicrotask(onChange),
      );
      return () => app.workspace.offref(ref);
    },
    ownTextSelection: platform.isMobile,
    notify: (message) => {
      new BaseNotice(message);
    },
    systemEdge: platform.isAndroidApp ? ANDROID_BACK_EDGE : 0,
    hanCutter: () => hanCutter(app),
  };
  if (platform.isMacOS && platform.isDesktopApp) {
    host.lookUp = () => {
      (target.element.win as ElectronWindow).electron?.remote
        .getCurrentWebContents()
        .showDefinitionForSelection();
    };
  }
  return host;
}
