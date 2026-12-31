import type {
  LowerEdge,
  PdfReader,
  ReaderCommand,
  ReaderHost,
} from "#/core/index.ts";
import type { ReaderLayer } from "#/obsidian/layer.ts";
import type { ItemView } from "obsidian";
import { Scope } from "obsidian";

import { editorApp } from "@zotlit/obsidian-kit/__fixtures__/editor-app.ts";
import { dispatchKey } from "@zotlit/obsidian-kit/__fixtures__/keymap.ts";
import { pressBack } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import coveredBottomCss from "@zotlit/obsidian-kit/covered-bottom.css?inline";

import { addListButtonPlace, obsidianHost } from "#/obsidian/host.ts";
import { bindReaderKeys } from "#/obsidian/keys.ts";
import { frame, installStyles } from "#test/reader.ts";
import { TRIAL_PLATFORM } from "#test/trial-host.ts";

export interface HostReport {
  readonly phone: {
    readonly platform: ReaderHost["platform"];
    readonly atRest: LowerEdge;
    readonly typing: LowerEdge;
    readonly heard: readonly LowerEdge[];
    readonly boxesLeft: number;
  };
  readonly tablet: { readonly atRest: LowerEdge; readonly typing: LowerEdge };
  readonly desktop: {
    readonly platform: ReaderHost["platform"];
    readonly statusBar: LowerEdge;
    readonly heard: readonly LowerEdge[];
    readonly backs: number;
  };
  readonly back: {
    readonly scopes: number;
    readonly presses: number;
    readonly pressesAfterRelease: number;
  };
  readonly listButton: {
    readonly afterTheArrows: boolean;
    readonly withoutArrows: boolean;
  };
  readonly pageKeys: Readonly<Record<string, readonly ReaderCommand[]>>;
}

function listButton(): HostReport["listButton"] {
  const viewWith = (...header: readonly HTMLElement[]) => {
    const containerEl = document.createElement("div");
    containerEl.append(...header);
    return Object.assign({} satisfies Partial<ItemView> as ItemView, {
      containerEl,
    });
  };
  const arrows = document.createElement("div");
  arrows.className = "view-header-nav-buttons";
  const place = addListButtonPlace(
    viewWith(arrows, document.createElement("div")),
  );
  return {
    afterTheArrows: place?.previousElementSibling === arrows,
    withoutArrows: addListButtonPlace(viewWith()) === undefined,
  };
}

/** What Arrow Right does with the focus on the paper, in the list and in a field. */
function pageKeys(): HostReport["pageKeys"] {
  const list = document.createElement("div");
  list.dataset.zprPart = "sidebar";
  const targets = {
    paper: document.createElement("div"),
    list: list.appendChild(document.createElement("button")),
    field: document.createElement("input"),
  };
  return Object.fromEntries(
    Object.entries(targets).map(([name, target]) => {
      const commands: ReaderCommand[] = [];
      const reader = {
        state: { get: () => ({ zoom: "page-width", find: { open: false } }) },
        command: (command: ReaderCommand) => commands.push(command) > 0,
      };
      const scope = new Scope();
      bindReaderKeys(scope, () =>
        Object.assign({} satisfies Partial<PdfReader> as PdfReader, reader),
      );
      dispatchKey(scope, { key: "ArrowRight" }, target);
      return [name, commands];
    }),
  );
}

export async function run(): Promise<HostReport> {
  installStyles();
  const style = document.createElement("style");
  style.textContent = coveredBottomCss;
  document.head.append(style);
  const { body } = document;
  body.className = "is-phone is-floating-nav";
  body.style.setProperty("--view-bottom-spacing", "64px");
  const app = editorApp();
  const hostFor = (platform: typeof TRIAL_PLATFORM) =>
    obsidianHost(
      Object.assign({} satisfies Partial<ReaderLayer> as ReaderLayer, {
        app,
        platform,
      }),
      {
        pdf: { source: { key: "paper", name: "paper.pdf", owner: null } },
        sourcePath: null,
        element: body,
      },
    );
  const phone = hostFor({ ...TRIAL_PLATFORM, isMobile: true, isPhone: true });
  const statusBar = document.createElement("div");
  statusBar.className = "status-bar";
  statusBar.style.height = "26px";
  body.append(statusBar);
  const desktop = hostFor(TRIAL_PLATFORM);

  const heard: LowerEdge[] = [];
  const heardOnDesktop: LowerEdge[] = [];
  const stop = phone.lowerEdge.subscribe((edge) => heard.push(edge));
  desktop.lowerEdge.subscribe((edge) => heardOnDesktop.push(edge));
  const atRest = phone.lowerEdge.get();
  const settle = async () => {
    await frame();
    await frame();
  };
  await settle();
  body.style.setProperty("--keyboard-height", "336px");
  await settle();
  const typing = phone.lowerEdge.get();
  const overDesktop = desktop.lowerEdge.get();
  stop();
  body.style.setProperty("--keyboard-height", "0px");
  statusBar.style.display = "none";
  await settle();

  const tabletEdge = (keyboardPx: number): LowerEdge => {
    body.style.setProperty("--keyboard-height", `${keyboardPx}px`);
    body.style.setProperty(
      "--safe-area-inset-bottom",
      `${Math.max(25, keyboardPx)}px`,
    );
    return phone.lowerEdge.get();
  };
  body.className = "";
  const tablet = { atRest: tabletEdge(0), typing: tabletEdge(336) };

  let presses = 0;
  let backsOnDesktop = 0;
  desktop.holdBack(() => backsOnDesktop++);
  pressBack();
  const release = phone.holdBack(() => presses++);
  const scopes = app.scopes.length;
  pressBack();
  pressBack();
  const held = presses;
  release();
  pressBack();
  return {
    phone: {
      platform: phone.platform,
      atRest,
      typing,
      heard,
      boxesLeft: document.querySelectorAll(".zpr-lower-edge-probe").length,
    },
    tablet,
    desktop: {
      platform: desktop.platform,
      statusBar: overDesktop,
      heard: heardOnDesktop,
      backs: backsOnDesktop,
    },
    back: { scopes, presses: held, pressesAfterRelease: presses - held },
    listButton: listButton(),
    pageKeys: pageKeys(),
  };
}
