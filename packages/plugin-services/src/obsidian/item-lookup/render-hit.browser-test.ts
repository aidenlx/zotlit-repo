declare const __RENDER_HIT_LAYOUT__: RenderHitLayoutInput;

export interface RenderHitLayoutInput {
  readonly obsidianCss: string;
  readonly tailwindCss: string;
  readonly instructions: string;
  readonly popupRows: readonly string[];
  readonly modalRows: readonly string[];
}

export interface PopupLayout {
  readonly width: number;
  readonly trailingFlairs: number;
  readonly inlineFlairs: number;
}

export interface RenderHitLayoutReport {
  readonly phonePopup: PopupLayout;
  readonly desktopPopup: PopupLayout;
  readonly wideModal: PopupLayout;
  readonly narrowModal: PopupLayout;
}

const PHONE_WIDTH = 390;

function visible(root: Element, selector: string): number {
  return [...root.querySelectorAll<HTMLElement>(selector)].filter((el) =>
    el.checkVisibility(),
  ).length;
}

async function measure({
  doc,
  bodyClass,
  html,
  target,
}: {
  doc: Document;
  bodyClass: string;
  html: string;
  target: string;
}): Promise<PopupLayout> {
  doc.body.className = bodyClass;
  doc.body.replaceChildren(
    ...new DOMParser().parseFromString(html, "text/html").body.childNodes,
  );
  const row = doc.body.querySelector<HTMLElement>(".zt-citations")!;
  await new Promise<void>((resolve) => {
    row.addEventListener("contentvisibilityautostatechange", (event) => {
      if (!(event as ContentVisibilityAutoStateChangeEvent).skipped) resolve();
    });
  });
  const el = doc.body.querySelector(target)!;
  return {
    width: Math.round(el.getBoundingClientRect().width),
    trailingFlairs: visible(el, '[data-hit-flair="trailing"]'),
    inlineFlairs: visible(el, '[data-hit-flair="inline"]'),
  };
}

function popup(rows: readonly string[], instructions: string): string {
  return `<div class="suggestion-container" style="left: 10px; top: 10px"><div class="suggestion">${rows.join("")}</div>${instructions}</div>`;
}

function modal(rows: readonly string[], width: string): string {
  return `<div class="modal-container mod-dim"><div class="modal prompt" style="width: ${width}"><div class="prompt-results">${rows.join("")}</div></div></div>`;
}

export async function run(): Promise<RenderHitLayoutReport> {
  const { obsidianCss, tailwindCss, instructions, popupRows, modalRows } =
    __RENDER_HIT_LAYOUT__;
  const style = async (doc: Document) => {
    const link = Object.assign(doc.createElement("link"), {
      rel: "stylesheet",
      href: obsidianCss,
    });
    const loaded = new Promise((resolve, reject) => {
      link.addEventListener("load", resolve);
      link.addEventListener("error", reject);
    });
    doc.head.append(
      link,
      Object.assign(doc.createElement("style"), { textContent: tailwindCss }),
    );
    await loaded;
  };
  await style(document);
  const phone = document.body.appendChild(
    Object.assign(document.createElement("iframe"), {
      width: String(PHONE_WIDTH),
      height: "700",
    }),
  );
  const phoneDoc = phone.contentDocument!;
  await style(phoneDoc);
  return {
    phonePopup: await measure({
      doc: phoneDoc,
      bodyClass: "theme-light is-mobile is-phone",
      html: popup(popupRows, instructions),
      target: ".suggestion-container",
    }),
    desktopPopup: await measure({
      doc: document,
      bodyClass: "theme-light",
      html: popup(popupRows, instructions),
      target: ".suggestion-container",
    }),
    wideModal: await measure({
      doc: document,
      bodyClass: "theme-light",
      html: modal(modalRows, "700px"),
      target: ".prompt-results",
    }),
    narrowModal: await measure({
      doc: document,
      bodyClass: "theme-light",
      html: modal(modalRows, "360px"),
      target: ".prompt-results",
    }),
  };
}
