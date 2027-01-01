import type { PopoverRequest, ReaderHost } from "#/core/host.ts";
import type { ReaderLayer } from "#/obsidian/layer.ts";

import { editorApp } from "@zotlit/obsidian-kit/__fixtures__/editor-app.ts";
import { pressTop } from "@zotlit/obsidian-kit/__fixtures__/keymap.ts";

import { obsidianHost } from "#/obsidian/host.ts";
import { testHost } from "#test/host.ts";
import {
  fixtureSource,
  installStyles,
  mountFixture,
  part,
  testEngine,
  within,
} from "#test/reader.ts";
import { watchSurfaces } from "#test/surfaces.ts";
import { TRIAL_PLATFORM } from "#test/trial-host.ts";

export interface PopoverReport {
  readonly opened: { readonly boxes: number[]; readonly focused: boolean };
  readonly moved: { readonly boxes: number[] };
  readonly openAfterRefusal: boolean;
  readonly closed: {
    readonly open: boolean;
    readonly focusBack: boolean;
    readonly openAfterReposition: boolean;
  };
  readonly calls: readonly string[];
  readonly displayPanel: {
    readonly openAfterPressInside: boolean;
    readonly openAfterPressOnPaper: boolean;
  };
}

async function pressAroundThePanel(
  obsidian: ReaderHost,
): Promise<PopoverReport["displayPanel"]> {
  installStyles();
  using engine = testEngine();
  const host = Object.assign(testHost(), {
    popover: (request: PopoverRequest) => obsidian.popover(request),
  });
  const next = watchSurfaces(host);
  using mounted = mountFixture(engine, {
    source: fixtureSource("pdf-reader/chrome.pdf"),
    host,
  });
  const { reader } = mounted;
  await within("open", reader.whenReady());
  const surface = next();
  part(reader, "display").click();
  const panel = () =>
    document.querySelector<HTMLElement>("[data-zpr-part='display-panel']");
  const shown = () => part(reader, "display").ariaExpanded === "true";
  const { hidden } = await within("the Display panel", surface);
  const press = (target: Element) =>
    target.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  press(panel()!.querySelector("button")!);
  const openAfterPressInside = shown() && panel() !== null;
  press(reader.pageAt(0)!.div);
  await within("the press on the paper closes it", hidden);
  return { openAfterPressInside, openAfterPressOnPaper: shown() };
}

export async function run(): Promise<PopoverReport> {
  const style = document.createElement("style");
  style.textContent = ".popover { position: absolute; }";
  document.head.append(style);
  const app = editorApp();
  const owner = document.createElement("div");
  owner.tabIndex = 0;
  const body = document.createElement("div");
  body.style.cssText = "width: 120px; height: 40px;";
  document.body.append(owner);
  owner.focus();

  const layer = Object.assign(
    {} satisfies Partial<ReaderLayer> as ReaderLayer,
    { app, platform: TRIAL_PLATFORM },
  );
  const host = obsidianHost(layer, {
    pdf: { source: { key: "paper", name: "paper.pdf", owner: null } },
    sourcePath: null,
    element: owner,
  });

  const calls: string[] = [];
  let mark = new DOMRect(300, 200, 50, 10);
  let keep = true;
  const popover = host.popover({
    anchor: { owner, rect: () => mark },
    body,
    initialFocus: true,
    place: ({ anchor, width, height }) => ({
      left: anchor.right - width,
      top: anchor.top - height,
    }),
    onCloseRequest: (reason) => {
      calls.push(reason);
      return keep;
    },
    onHidden: () => calls.push("hidden"),
  });
  const boxes = () => {
    const { left, top, width, height } = body.getBoundingClientRect();
    return [left, top, width, height];
  };
  const escape = () => pressTop(app, { key: "Escape" }, body);

  const opened = {
    boxes: boxes(),
    focused: body.parentElement === document.activeElement,
  };
  mark = new DOMRect(300, 120, 50, 10);
  popover.reposition();
  const moved = { boxes: boxes() };
  escape();
  const openAfterRefusal = body.isConnected;
  keep = false;
  escape();
  const open = body.isConnected;
  const focusBack = document.activeElement === owner;
  popover.reposition();
  popover.hide();
  return {
    opened,
    moved,
    openAfterRefusal,
    closed: { open, focusBack, openAfterReposition: body.isConnected },
    calls,
    displayPanel: await pressAroundThePanel(host),
  };
}
