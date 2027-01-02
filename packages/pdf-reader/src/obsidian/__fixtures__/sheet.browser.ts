import type { SheetHandle, SheetRequest } from "#/core/index.ts";
import type { ReaderLayer } from "#/obsidian/layer.ts";

import { editorApp } from "@zotlit/obsidian-kit/__fixtures__/editor-app.ts";
import { pressTop } from "@zotlit/obsidian-kit/__fixtures__/keymap.ts";
import { pressBack } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";

import { obsidianHost } from "#/obsidian/host.ts";
import {
  installStyles,
  observeFor,
  openWindow,
  pause,
  until,
} from "#test/reader.ts";
import { TRIAL_PLATFORM } from "#test/trial-host.ts";

export interface SheetReport {
  readonly topShares: {
    readonly opened: number;
    readonly held: number;
    readonly pulledUp: number;
    readonly refused: number;
    readonly withField: number;
  };
  readonly closes: Readonly<
    Record<string, { readonly calls: string[]; readonly focusBack: boolean }>
  >;
  readonly heldBackPresses: number;
  readonly scrolledByHandTo: number;
  readonly sidebarModals: Readonly<
    Record<"open" | "hide" | "back" | "sidebar", number>
  >;
  readonly left: { readonly menus: number; readonly scopes: number };
}

const REST_TO_AVOID_FLICK_MS = 150;

const KEYBOARD_PX = 200;

const FINGER = { pointerId: 2, pointerType: "touch" } as const;

const OBSIDIAN_KEYBOARD_SCROLL_MS = 150;

const OBSIDIAN_STAND_IN_CSS = `
  body { margin: 0; --view-header-height: 44px; --touch-size-m: 44px; --safe-area-inset-top: 0px;
    --anim-duration-moderate: 60ms; --anim-motion-swing: linear; }
  .menu { display: flex; flex-direction: column; }
  .menu.mod-sheet { position: fixed; bottom: 0; left: 0; right: 0; }
  .mod-sheet .menu-grabber { height: 4px; margin: 8px auto; }`;

function giveObsidianHelpers(doc: Document): void {
  Object.assign(doc, { win: doc.defaultView });
  doc.body.replaceWith(document.createElement("body"));
}

export async function run(): Promise<SheetReport> {
  installStyles();
  const style = document.createElement("style");
  style.textContent = OBSIDIAN_STAND_IN_CSS;
  document.head.append(style);
  const app = editorApp();
  const owner = document.createElement("div");
  owner.tabIndex = 0;
  document.body.append(owner);
  const hostOf = (element: HTMLElement) =>
    obsidianHost(
      Object.assign({} satisfies Partial<ReaderLayer> as ReaderLayer, {
        app,
        platform: { ...TRIAL_PLATFORM, isMobile: true, isPhone: true },
      }),
      {
        pdf: { source: { key: "paper", name: "paper.pdf", owner: null } },
        sourcePath: null,
        element,
      },
    );
  const host = hostOf(owner);

  const open = (request: Partial<SheetRequest> = {}, from = owner) => {
    from.focus();
    const calls: string[] = [];
    const handle = hostOf(from).sheet({
      owner: from,
      body: document.createElement("div"),
      label: "Contents",
      detents: ["closed", "half", "full"],
      opensAt: "half",
      onCloseRequest: (reason) => {
        calls.push(reason);
        return false;
      },
      onHidden: () => calls.push("hidden"),
      ...request,
    });
    return { calls, handle };
  };
  const sheet = () => document.querySelector<HTMLElement>(".zpr-sheet")!;
  const still = async () => {
    await Promise.all(
      sheet()
        .getAnimations()
        .map(({ finished }) => finished),
    );
    return sheet().getBoundingClientRect().top / innerHeight;
  };
  const strip = () => document.querySelector("[data-ignore-swipe='true']")!;
  const point = (type: string, y: number) =>
    strip().dispatchEvent(
      new PointerEvent(type, { ...FINGER, bubbles: true, clientY: y }),
    );
  const pull = async (dy: number) => {
    const from = sheet().getBoundingClientRect().top + 10;
    point("pointerdown", from);
    point("pointermove", from + dy * innerHeight);
    await until("held", () => "dragging" in sheet().dataset);
    const held = sheet().getBoundingClientRect().top / innerHeight;
    await pause(REST_TO_AVOID_FLICK_MS);
    point("pointerup", from + dy * innerHeight);
    return held;
  };

  const kept = open({ onCloseRequest: () => true });
  const opened = await still();
  const held = await pull(0.1);
  await still();
  await pull(-0.4);
  const pulledUp = await still();
  await pull(0.9);
  const refused = await still();
  kept.handle.hide();
  await until("hidden", () => kept.calls.includes("hidden"));

  const searchField = document.createElement("input");
  searchField.type = "search";
  const writing = open({ body: searchField });
  searchField.focus();
  const withField = await still();
  writing.handle.hide();
  await until("hidden", () => writing.calls.includes("hidden"));

  const closes: Record<string, SheetReport["closes"][string]> = {};
  const close = async (
    name: string,
    act: (handle: SheetHandle) => unknown,
    request?: Partial<SheetRequest>,
  ) => {
    const { calls, handle } = open(request);
    await still();
    await act(handle);
    await until(`${name} closes`, () => calls.includes("hidden"));
    handle.hide();
    pressBack();
    closes[name] = { calls, focusBack: document.activeElement === owner };
  };
  await close("drag", () => pull(0.45));
  await close("escape", () => pressTop(app, { key: "Escape" }, sheet()));
  let heldBackPresses = 0;
  const release = host.holdBack(() => heldBackPresses++);
  await close("back", pressBack);
  release();
  await close("sidebar", () =>
    document.body.classList.add("is-primary-sidedock-open"),
  );
  await close(
    "outside",
    () => document.querySelector<HTMLElement>(".suggestion-bg")!.click(),
    { modal: true },
  );
  await close("hide", (handle) => handle.hide());

  using sidebar = openWindow();
  const sidebarDocument = sidebar.document;
  giveObsidianHelpers(sidebarDocument);
  sidebarDocument.body.addClass("is-sidebar-web-view");
  const view = sidebarDocument.body.createDiv();
  const drawer = { collapsed: false };
  Object.assign(app.workspace, {
    leftSplit: drawer,
    rightSplit: { collapsed: true },
  });
  const modals = () =>
    sidebarDocument.querySelectorAll("body > .modal-container").length;
  const modalsAfter = async (name: string, leave: () => void) => {
    const { calls } = open({}, view);
    leave();
    await until(`${name} closes in the sidebar`, () => calls.includes("hidden"));
    return modals();
  };
  const afterBack = await modalsAfter("back", pressBack);
  const afterSidebar = await modalsAfter("the sidebar", () => {
    drawer.collapsed = true;
    document.body.classList.remove("is-primary-sidedock-open");
  });

  const form = document.createElement("div");
  const field = document.createElement("input");
  field.style.marginTop = "150vh";
  form.append(field);
  const obsidianScrolled = Promise.withResolvers<void>();
  window.addEventListener("keyboardWillShow", ({ timeStamp }) => {
    const frame = (time: number) => {
      form.parentElement!.scrollTop = 0;
      if (time - timeStamp < OBSIDIAN_KEYBOARD_SCROLL_MS)
        requestAnimationFrame(frame);
      else obsidianScrolled.resolve();
    };
    requestAnimationFrame(frame);
  });
  drawer.collapsed = false;
  const typing = open({ body: form, opensAt: "full" }, view);
  const whileOpen = modals();
  const scroller = form.parentElement!;
  await Promise.all(
    scroller.parentElement!.getAnimations().map(({ finished }) => finished),
  );
  field.focus({ preventScroll: true });
  const keyboard = `${KEYBOARD_PX}px`;
  sidebarDocument.documentElement.style.setProperty(
    "--keyboard-height",
    keyboard,
  );
  sidebarDocument.body.style.setProperty(
    "--zotlit-sheet-covered-bottom",
    keyboard,
  );
  window.dispatchEvent(new Event("keyboardWillShow"));
  await obsidianScrolled.promise;
  await until(
    "the focused field above the keyboard",
    () =>
      field.getBoundingClientRect().bottom <= field.win.innerHeight - KEYBOARD_PX,
  );
  scroller.scrollTop = 0;
  await observeFor(100, "the place of the scroll by hand");
  const scrolledByHandTo = scroller.scrollTop;
  typing.handle.hide();
  await until("hidden", () => typing.calls.includes("hidden"));

  return {
    topShares: { opened, held, pulledUp, refused, withField },
    closes,
    heldBackPresses,
    scrolledByHandTo,
    sidebarModals: {
      open: whileOpen,
      hide: modals(),
      back: afterBack,
      sidebar: afterSidebar,
    },
    left: {
      menus:
        document.body.childElementCount -
        [owner, sidebarDocument.defaultView!.frameElement].length,
      scopes: app.scopes.length,
    },
  };
}
