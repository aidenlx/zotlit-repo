import type {
  SheetCloseReason,
  SheetHandle,
  SheetRequest,
} from "#/core/index.ts";
import type { App } from "obsidian";

import {
  dragSheet,
  hideNavbar,
  holdFocusAndKeys,
  keepFocusAboveKeyboard,
  liftSidebar,
  watchSidebars,
} from "@zotlit/obsidian-kit/sheet-host.ts";
import type { Detent } from "@zotlit/ui/sheet-drag.ts";

export function showSheet(
  app: App,
  {
    owner,
    header,
    body,
    label,
    detents,
    opensAt,
    modal = false,
    onCloseRequest,
    onHidden,
  }: SheetRequest,
): SheetHandle {
  const { doc } = owner;
  let detent: Detent = opensAt;
  let drag: AbortController | null = null;

  const backdrop = modal
    ? doc.body.createDiv("suggestion-bg zpr-sheet-backdrop")
    : null;
  // Obsidian turns off its native buttons for each menu that is a child of the body.
  const layer = modal ? null : doc.body.createDiv("zpr-sheet-layer");
  const sheet = (layer ?? doc.body).createDiv({
    cls: "menu mod-sheet zpr-sheet",
    attr: { role: "dialog", tabindex: -1, "aria-label": label },
  });
  if (modal) sheet.ariaModal = "true";
  const strip = sheet.createDiv({
    cls: "zpr-sheet-strip",
    attr: { "data-ignore-swipe": "true" },
  });
  strip.createDiv("menu-grabber");
  if (header) strip.append(header);
  const scroller = sheet.createDiv("zpr-sheet-body");
  scroller.append(body);

  const moveTo = (next: Detent) => {
    detent = next;
    sheet.dataset.detent = next;
  };
  moveTo(opensAt);

  const hide = () => {
    if (detent === "closed") return;
    const held = sheet.contains(doc.activeElement);
    moveTo("closed");
    drag?.abort();
    for (const release of releases) release();
    if (held) owner.focus({ preventScroll: true });
    sheet.addClass("is-closing");
    backdrop?.addClass("is-closing");
    const motions = sheet.getAnimations().map(({ finished }) => finished);
    void Promise.allSettled(motions).then(() => {
      for (const element of [backdrop, sheet, layer]) element?.remove();
      onHidden?.();
    });
  };
  const requestClose = (reason: SheetCloseReason) => {
    if (!onCloseRequest?.(reason)) hide();
  };

  const releases = [
    holdFocusAndKeys(app, sheet, requestClose),
    watchSidebars(app, doc, () => requestClose("sidebar")),
    keepFocusAboveKeyboard(scroller),
    liftSidebar(doc),
    ...(modal ? [] : [hideNavbar(app)]),
  ];
  strip.addEventListener("pointerdown", (press) => {
    const started = dragSheet({
      app,
      sheet,
      handle: strip,
      press,
      detents,
      from: detent,
      offsetProperty: "--zpr-sheet-drag",
      onSettle: (next) => {
        if (next === "closed") requestClose("drag");
        else moveTo(next);
      },
    });
    if (started) drag = started;
  });
  // Half of the sheet and the keyboard leave no room for what a field finds.
  sheet.addEventListener("focusin", ({ target }) => {
    const full = detents.includes("full") && detent !== "closed";
    if (full && (target as Element).matches("input[type='search'], textarea"))
      moveTo("full");
  });
  backdrop?.addEventListener("mousedown", (event) => event.preventDefault());
  backdrop?.addEventListener("click", () => requestClose("outside"));

  return {
    setLabel: (next) => {
      sheet.ariaLabel = next;
    },
    hide,
  };
}
