import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Cloud } from "@zotlit/cloud-testing";
import type { PdfReader } from "@zotlit/pdf-reader";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { READ_ALL_ACCESS } from "@zotlit/web-library/fake-zotero-api";

import {
  adb,
  inObsidian,
  openMenu,
  savedLogcat,
  screenshot,
  nativeElement,
  tap,
  tapElement,
  waitForDevice,
} from "./android.ts";
import type { OnlineLibrary } from "./online-library.ts";
import {
  ABSENT,
  allowOnAccountPage,
  connectionReads,
  FIRST,
  HELD,
  IN_ZOTERO,
  LATER_MARK,
  FIRST_MARKS,
  noticeShows,
  openPdfFromCard,
  prepareOnlineLibraryVault,
  prepareVaultWithNoKey,
  restartObsidian,
  SECOND,
  showLibraryRow,
  signInAndConnectAfterEarlyReturns,
  signInFromSignedOutNotice,
  signOutFromSettings,
  startOnlineLibrary,
  TO_DOWNLOAD,
  TO_KEEP,
  replaceFileHost,
  ZOTERO,
  ZOTERO_KEY,
} from "./online-library.ts";
import { SOURCE_VIEW, pageShown, sourceTabs, tabsOf } from "./reader-tabs.ts";

import { e2eResultsDir } from "#results-dir.ts";

const NOTE_PATH = "Reading/Papers to read.md";
const NOTE_TEXT = [
  "# Papers to read",
  ...Array.from(
    { length: 120 },
    (_, line) =>
      `Line ${line} of the reading notes, long enough to wrap on a phone.`,
  ),
  "```zotquery",
  "views:",
  "  - type: table",
  "    name: Papers",
  "    from: items",
  "    order:",
  "      - title",
  "```",
  ...Array.from({ length: 40 }, (_, line) => `Closing line ${line}.`),
].join("\n");

const capture = (name: string) =>
  screenshot(join(e2eResultsDir(), `open-attachment-${name}.png`));

const openPdfFromMark = async (item: string) => {
  const { x, y } = await inObsidian(
    (_context, { item }) => {
      const mark = document.querySelector<HTMLElement>(
        `[data-query-papers-row="${item}"] [data-query-papers-open-pdf]`,
      );
      if (!mark) throw new Error(`The row ${item} has no PDF mark to tap`);
      mark.scrollIntoView({ block: "nearest" });
      const box = mark.getBoundingClientRect();
      return {
        x: Math.round((box.left + box.width / 2) * devicePixelRatio),
        y: Math.round((box.top + box.height / 2) * devicePixelRatio),
      };
    },
    { item },
  );
  await adb(["shell", "input", "tap", String(x), String(y)]);
};

const openNote = () =>
  inObsidian(
    async ({ app }, { path, text }) => {
      const folder = path.split("/")[0] ?? "";
      if (!app.vault.getFolderByPath(folder))
        await app.vault.createFolder(folder);
      if (!app.vault.getFileByPath(path)) await app.vault.create(path, text);
      const leaf = app.workspace.getLeaf("tab");
      await leaf.setViewState({
        type: "markdown",
        state: { file: path, mode: "source", source: false },
        active: true,
      });
      const { editor } = leaf.view as import("obsidian").MarkdownView;
      editor.setCursor({ line: 4, ch: 6 });
      editor.scrollIntoView(
        { from: { line: 118, ch: 0 }, to: { line: 130, ch: 0 } },
        true,
      );
      await new Promise((wait) => setTimeout(wait, 800));
      return leaf.id;
    },
    { path: NOTE_PATH, text: NOTE_TEXT },
  );

const noteTab = (id: string) =>
  inObsidian(
    ({ app }, { id }) => {
      const leaf = app.workspace.getLeafById(id);
      let rootTabs = 0;
      app.workspace.iterateRootLeaves(() => {
        rootTabs++;
      });
      if (!leaf) return { gone: true, rootTabs } as const;
      const view = leaf.view as import("obsidian").View & {
        file?: { path: string } | null;
        editor?: import("obsidian").Editor;
        reader?: {
          state: { get(): { status: string; pageIndex: number } };
          renderedPages(): readonly { pageIndex: number }[];
        } | null;
      };
      const reader = view.reader ?? null;
      const eState = leaf.getEphemeralState() as { scroll?: number };
      return {
        gone: false,
        rootTabs,
        type: view.getViewType(),
        file: view.file?.path ?? null,
        cursor: view.editor?.getCursor() ?? null,
        scroll: eState.scroll ?? null,
        back: leaf.history.backHistory.length,
        stop:
          leaf.view.containerEl.querySelector(
            '[data-zpr-part="source-status"] button',
          ) !== null,
        status: reader?.state.get().status ?? null,
        pageIndex: reader?.state.get().pageIndex ?? null,
        rendered:
          reader?.renderedPages().map(({ pageIndex }) => pageIndex) ?? [],
      } as const;
    },
    { id },
  );

const tapPdfInNote = (
  id: string,
  { item, pdf }: { item: string; pdf: string },
) =>
  inObsidian(
    async ({ app }, { id, item, pdf }) => {
      const note = app.workspace.getLeafById(id)?.view.containerEl;
      const find = async (selector: string) => {
        for (let attempt = 0; attempt < 60; attempt++) {
          const found = note?.querySelector<HTMLElement>(selector);
          if (found) return found;
          await new Promise((wait) => setTimeout(wait, 250));
        }
        throw new Error(`The Query Block of the note shows no ${selector}`);
      };
      const link = `[data-query-table-row="attachment"][data-query-key$="${pdf}"] [data-query-open="attachment"]`;
      if (!note?.querySelector(link))
        (await find(`[data-query-expand$="${item}"]`)).click();
      (await find(link)).click();
    },
    { id, item, pdf },
  );

const inTab = (id: string, act: "stop" | "page-2") =>
  inObsidian(
    ({ app }, { id, act }) => {
      const leaf = app.workspace.getLeafById(id);
      if (act === "page-2") leaf?.setEphemeralState({ subpath: "#page=2" });
      else
        leaf?.view.containerEl
          .querySelector<HTMLElement>('[data-zpr-part="source-status"] button')
          ?.click();
    },
    { id, act },
  );

const forwardBytes = (id: string) =>
  inObsidian(
    ({ app }, { id }) => {
      const history = app.workspace.getLeafById(id)?.history;
      return JSON.stringify(
        Reflect.get(history ?? {}, "forwardHistory") as unknown,
      ).length;
    },
    { id },
  );

const shownTab = () =>
  inObsidian(({ app }) => {
    let tabs = 0;
    app.workspace.iterateRootLeaves(() => {
      tabs++;
    });
    const leaf = app.workspace.getMostRecentLeaf();
    return {
      tabs,
      shown: leaf?.view.getViewType() ?? null,
      stop:
        leaf?.view.containerEl.querySelector(
          '[data-zpr-part="source-status"] button',
        ) != null,
    };
  }, undefined);

const rowText = (item: string) =>
  inObsidian(
    (_context, { item }) =>
      document.querySelector(`[data-query-papers-row="${item}"]`)
        ?.textContent ?? "",
    { item },
  );

const besideLibraryView = () =>
  inObsidian(({ app }) => {
    const [library] = app.workspace.getLeavesOfType("zotlit-library");
    if (!library) throw new Error("The Library View is not open");
    app.workspace.setActiveLeaf(library, { focus: true });
    const blank = app.workspace.getLeaf("tab");
    app.workspace.setActiveLeaf(library, { focus: true });
    return blank.id;
  }, undefined);

const stopInShownTab = () =>
  inObsidian(({ app }) => {
    app.workspace
      .getMostRecentLeaf()
      ?.view.containerEl.querySelector<HTMLElement>(
        '[data-zpr-part="source-status"] button',
      )
      ?.click();
  }, undefined);

const closeTab = (id: string) =>
  inObsidian(
    ({ app }, { id }) => {
      app.workspace.getLeafById(id)?.detach();
    },
    { id },
  );

const watchNotices = () =>
  inObsidian(() => {
    const shown: HTMLElement[] = [];
    new MutationObserver((records) => {
      for (const { addedNodes } of records)
        for (const node of addedNodes) {
          if (!(node instanceof HTMLElement)) continue;
          for (const notice of [node, ...node.querySelectorAll(".notice")])
            if (
              notice instanceof HTMLElement &&
              notice.matches(".notice") &&
              !shown.includes(notice)
            )
              shown.push(notice);
        }
    }).observe(document.body, { childList: true, subtree: true });
    Object.assign(window, { zotlitNotices: shown });
  }, undefined);

const shownNotices = () =>
  inObsidian(
    () =>
      "zotlitNotices" in window && Array.isArray(window.zotlitNotices)
        ? window.zotlitNotices.map((notice: HTMLElement) =>
            notice.textContent.trim(),
          )
        : [],
    undefined,
  );

type PlacedReader = {
  container: HTMLElement;
  settled(): Promise<void>;
  set(intent: { zoom: number }): void;
  navigate(target: { pageIndex: number }): Promise<string>;
  state: { get(): { zoom: unknown; scale: number; pageIndex: number } };
  pageAt(pageIndex: number): {
    div: HTMLElement;
    viewport: { convertToPdfPoint(x: number, y: number): number[] };
  } | null;
};

const marksOf = (name: string) =>
  inObsidian(
    ({ app }, { type, name }) => {
      const view = app.workspace
        .getLeavesOfType(type)
        .find((leaf) => leaf.getDisplayText() === name)?.view;
      const drawn = new Map<string, string | null>();
      for (const mark of view?.containerEl.querySelectorAll<SVGElement>(
        "[data-zotero-annotation-key]",
      ) ?? []) {
        const key = mark.dataset.zoteroAnnotationKey;
        if (key !== undefined && !drawn.has(key))
          drawn.set(key, mark.getAttribute("fill"));
      }
      const popup = document.querySelector<HTMLElement>(".zt-pdf-mark-popup");
      return {
        fills: Object.fromEntries(drawn),
        selected:
          view?.containerEl.querySelector<SVGElement>(
            "[data-zotero-annotation-key].is-selected",
          )?.dataset.zoteroAnnotationKey ?? null,
        popup: popup && {
          verbs: Array.from(
            popup.querySelectorAll<HTMLElement>("[data-zt-verb]"),
            (verb) => verb.dataset.ztVerb ?? "",
          ),
          text: popup.innerText,
          cut: Array.from(popup.querySelectorAll(".zt-annot-comment")).some(
            (comment) =>
              comment.getBoundingClientRect().right >
              popup.getBoundingClientRect().right,
          ),
        },
      };
    },
    { type: SOURCE_VIEW, name },
  );

const popupDrawn = () =>
  inObsidian(async () => {
    const popup = document.querySelector(".zt-pdf-mark-popup");
    const moving = popup?.getAnimations({ subtree: true }) ?? [];
    await Promise.all(moving.map(({ finished }) => finished));
  }, undefined);

const tapMark = async (key: string) => {
  const [x, y] = await pointOf(`[data-zotero-annotation-key="${key}"]`);
  await adb(["shell", "input", "tap", x, y]);
};

/** On a phone a notice is a native view that takes the touches, also after its `.notice` element is gone. */
const noticeLeaves = (words: string) =>
  waitForDevice(() => nativeElement(words), {
    ready: (notice) => notice === undefined,
    what: `the notice with "${words}" to leave the screen`,
  });
const wordOnScreen = (name: string, line: string, word: string) =>
  inObsidian(
    ({ app }, { type, name, line, word }) => {
      const view = app.workspace
        .getLeavesOfType(type)
        .find((leaf) => leaf.getDisplayText() === name)?.view;
      for (const span of view?.containerEl.querySelectorAll(
        ".textLayer span",
      ) ?? []) {
        const text = span.firstChild;
        if (!(text instanceof Text) || !text.data.includes(line)) continue;
        const range = document.createRange();
        const start = text.data.indexOf(word, text.data.indexOf(line));
        range.setStart(text, start);
        range.setEnd(text, start + word.length);
        const { left, right, top, bottom } = range.getBoundingClientRect();
        return {
          left: left * devicePixelRatio,
          right: right * devicePixelRatio,
          middleY: ((top + bottom) / 2) * devicePixelRatio,
        };
      }
      throw new Error(`${name} shows no "${line}"`);
    },
    { type: SOURCE_VIEW, name, line, word },
  );

const selectedInPdf = (name: string) =>
  inObsidian(
    ({ app }, { type, name }) => {
      const view = app.workspace
        .getLeavesOfType(type)
        .find((leaf) => leaf.getDisplayText() === name)?.view as
        | {
            containerEl: HTMLElement;
            reader?: {
              textSelection?: { get(): { text: string } | null } | null;
            } | null;
          }
        | undefined;
      const copy = document
        .querySelector('.zt-pdf-mark-popup [data-zt-verb="copy"]')
        ?.getBoundingClientRect();
      const handle = view?.containerEl.querySelector(
        '[data-zpr-part="selection-handle"][data-end="end"]',
      );
      const grip = handle?.getBoundingClientRect();
      const stem = handle
        ?.querySelector('[data-zpr-part="selection-stem"]')
        ?.getBoundingClientRect();
      return {
        text: view?.reader?.textSelection?.get()?.text ?? null,
        copy: copy
          ? {
              x: (copy.x + copy.width / 2) * devicePixelRatio,
              y: (copy.y + copy.height / 2) * devicePixelRatio,
            }
          : null,
        handle:
          grip && stem
            ? {
                x: (grip.x + grip.width / 2) * devicePixelRatio,
                y: (grip.y + grip.height / 2) * devicePixelRatio,
                fromEnd:
                  (grip.x + grip.width / 2 - stem.x - stem.width / 2) *
                  devicePixelRatio,
              }
            : null,
        native: String(getSelection()),
      };
    },
    { type: SOURCE_VIEW, name },
  );

const watchCopies = () =>
  inObsidian(() => {
    const copied: string[] = [];
    const { clipboard } = navigator;
    const write = clipboard.writeText.bind(clipboard);
    clipboard.writeText = async (text) => {
      await write(text);
      copied.push(text);
    };
    Object.assign(window, { zotlitCopied: copied });
  }, undefined);

const copies = () =>
  inObsidian(
    () =>
      "zotlitCopied" in window && Array.isArray(window.zotlitCopied)
        ? (window.zotlitCopied as string[])
        : [],
    undefined,
  );

const swipe = (
  from: { x: number; y: number },
  to: { x: number; y: number },
  ms: number,
) =>
  adb([
    "shell",
    "input",
    "swipe",
    ...[from.x, from.y, to.x, to.y, ms].map((value) =>
      String(Math.round(value)),
    ),
  ]);

const holdNoteTool = (name: string) =>
  inObsidian(
    ({ app }, { type, name }) => {
      const view = app.workspace
        .getLeavesOfType(type)
        .find((leaf) => leaf.getDisplayText() === name)?.view as
        | { reader?: Pick<PdfReader, "contributed"> | null }
        | undefined;
      const note = view?.reader?.contributed
        .get()
        .tools.flatMap(({ value }) => value)
        .find(({ id }) => id === "note");
      if (!note) throw new Error("The tab has no note tool");
      return note.held(true);
    },
    { type: SOURCE_VIEW, name },
  );

const writeNoteOnPage = async (name: string, comment: string) => {
  await holdNoteTool(name);
  await adb([
    "shell",
    "input",
    "tap",
    ...(await pointOf('.page[data-page-number="1"]')),
  ]);
  await waitForDevice(
    () => inObsidian(() => document.activeElement?.className ?? "", undefined),
    {
      ready: (focused) => focused.includes("cm-content"),
      what: "a tap on the page to place a note and open its comment",
    },
  );
  await adb(["shell", "input", "text", comment.replaceAll(" ", "%s")]);
  await waitForDevice(() => marksOf(name), {
    ready: ({ popup }) => popup?.text.includes(comment) ?? false,
    what: "the comment of the note to show the typed text",
  });
  await adb([
    "shell",
    "input",
    "tap",
    ...(await pointOf(".workspace-leaf.mod-active .view-header-title")),
  ]);
  await waitForDevice(() => marksOf(name), {
    ready: ({ popup }) => popup === null,
    what: "a tap outside the popup to store the comment and close it",
  });
};

const placeInTab = (id: string) =>
  inObsidian(
    async ({ app }, { id }) => {
      const view = app.workspace.getLeafById(id)?.view as
        | { reader?: PlacedReader | null }
        | undefined;
      const reader = view?.reader;
      if (!reader) throw new Error("The tab shows no PDF");
      await reader.settled();
      const { zoom, pageIndex } = reader.state.get();
      const page = reader.pageAt(pageIndex);
      if (!page) throw new Error(`The PDF has no page ${pageIndex}`);
      const box = page.div.getBoundingClientRect();
      const edge = reader.container.getBoundingClientRect();
      const [left = 0, top = 0] = page.viewport.convertToPdfPoint(
        edge.left - box.left - page.div.clientLeft,
        edge.top - box.top - page.div.clientTop,
      );
      return { zoom, pageIndex, left, top };
    },
    { id },
  );

const zoomInsidePage2 = (id: string) =>
  inObsidian(
    async ({ app }, { id }) => {
      const view = app.workspace.getLeafById(id)?.view as
        | { reader?: PlacedReader | null }
        | undefined;
      const reader = view?.reader;
      if (!reader) throw new Error("The tab shows no PDF");
      const settle = () => new Promise((wait) => setTimeout(wait, 250));
      reader.set({ zoom: 1.6 });
      for (let attempt = 0; reader.state.get().scale !== 1.6; attempt++) {
        if (attempt > 40) throw new Error("The PDF did not zoom to 1.6");
        await settle();
      }
      await reader.navigate({ pageIndex: 1 });
      await reader.settled();
      reader.container.scrollTop += 120;
      reader.container.scrollLeft += 60;
    },
    { id },
  );

const command = (id: string) =>
  inObsidian(({ app }, { id }) => app.commands.executeCommandById(id), { id });

const traceOpens = () =>
  inObsidian(() => {
    const lines: unknown[] = [];
    const info = console.info.bind(console);
    console.info = (...args: unknown[]) => {
      const format = String(args[0]);
      if (format.includes("attachment-open"))
        lines.push({
          line: format.split("%c").at(-1),
          ...(args.at(-1) as object),
        });
      info(...args);
    };
    Object.assign(window, { zotlitOpenTrace: lines });
  }, undefined);

const holdRequests = (origin: string, hold: boolean) =>
  inObsidian(
    (_context, { origin, hold }) => {
      const real: unknown = Reflect.get(window, "zotlitRealFetch");
      if (typeof real === "function") window.fetch = real as typeof fetch;
      Reflect.deleteProperty(window, "zotlitRealFetch");
      if (!hold) return;
      const send = window.fetch;
      Reflect.set(window, "zotlitRealFetch", send);
      window.fetch = (input, init) =>
        String(input instanceof Request ? input.url : input).startsWith(origin)
          ? new Promise((_resolve, reject) => {
              init?.signal?.addEventListener("abort", () =>
                reject(new DOMException("Stopped", "AbortError")),
              );
            })
          : send(input, init);
    },
    { origin, hold },
  );

const gateRequests = (origin: string, gated: boolean) =>
  inObsidian(
    (_context, { origin, gated }) => {
      const release: unknown = Reflect.get(window, "zotlitReleaseRequests");
      if (typeof release === "function") (release as () => void)();
      Reflect.deleteProperty(window, "zotlitReleaseRequests");
      if (!gated) return;
      const send = window.fetch;
      const open = Promise.withResolvers<void>();
      Reflect.set(window, "zotlitReleaseRequests", () => {
        window.fetch = send;
        open.resolve();
      });
      window.fetch = (input, init) =>
        String(input instanceof Request ? input.url : input).startsWith(origin)
          ? open.promise.then(() => send(input, init))
          : send(input, init);
    },
    { origin, gated },
  );

const openLines = (text: string) =>
  inObsidian(
    (_context, { text }) =>
      ("zotlitOpenTrace" in window && Array.isArray(window.zotlitOpenTrace)
        ? (window.zotlitOpenTrace as unknown[])
        : []
      ).filter(
        (line) =>
          typeof line === "object" &&
          line !== null &&
          "line" in line &&
          String(line.line).includes(text),
      ).length,
    { text },
  );

const deviceMark = (item: string) =>
  inObsidian(
    (_context, { item }) =>
      document
        .querySelector(
          `[data-query-papers-row="${item}"] [data-query-papers-device]`,
        )
        ?.getAttribute("data-query-papers-device") ?? null,
    { item },
  );

const KEEP_ENTRIES = [
  m.keep_menu_download(),
  m.keep_menu_remove(),
  m.keep_menu_keep(),
];

const keepEntries = async () =>
  (await openMenu())?.filter(({ title }) => KEEP_ENTRIES.includes(title)) ??
  null;

const menuShown = (what: string) =>
  waitForDevice(keepEntries, {
    ready: (shown) => shown !== null && shown.length > 0,
    what,
  });

const menuClosed = (what: string) =>
  waitForDevice(keepEntries, { ready: (entries) => entries === null, what });

const pointOf = (selector: string, text: string | null = null) =>
  inObsidian(
    (_context, { selector, text }) => {
      const target = Array.from(
        document.querySelectorAll<HTMLElement>(selector),
      ).find(
        (candidate) =>
          text === null ||
          (candidate.childElementCount === 0 &&
            candidate.textContent.trim() === text),
      );
      if (!target) throw new Error(`The screen shows no ${selector} ${text}`);
      target.scrollIntoView({ block: "nearest" });
      const box = target.getBoundingClientRect();
      return [
        String(Math.round((box.left + box.width / 2) * devicePixelRatio)),
        String(Math.round((box.top + box.height / 2) * devicePixelRatio)),
      ] as const;
    },
    { selector, text },
  );

const rowMenu = async (item: string) => {
  const [x, y] = await pointOf(
    `[data-query-papers-row="${item}"] [data-query-papers-title]`,
  );
  await adb(["shell", "input", "swipe", x, y, x, y, "800"]);
  return menuShown(`a long press on the row ${item} to show its menu`);
};

const paneMenu = async (name: string) => {
  await inObsidian(
    ({ app }, { type, name }) => {
      const leaf = app.workspace
        .getLeavesOfType(type)
        .find((candidate) => candidate.getDisplayText() === name);
      const button = (
        leaf?.view as { moreOptionsButtonEl?: HTMLElement } | undefined
      )?.moreOptionsButtonEl;
      if (!button) throw new Error(`The tab of ${name} has no More options`);
      button.click();
    },
    { type: SOURCE_VIEW, name },
  );
  return menuShown(`More options of the tab of ${name} to show its menu`);
};

const chooseInMenu = async (title: string) => {
  const native = await nativeElement(title);
  if (native) await tapElement(native);
  else
    await adb(["shell", "input", "tap", ...(await pointOf(".menu *", title))]);
  await menuClosed(`the menu to close after ${title}`);
};

const markBecomes = (item: string, mark: string | null, what: string) =>
  waitForDevice(() => deviceMark(item), {
    ready: (shown) => shown === mark,
    what,
    timeoutMs: 60_000,
  });

const drawnOnceShown = (name: string) =>
  inObsidian(
    async ({ app }, { type, name }) => {
      const leaf = app.workspace
        .getLeavesOfType(type)
        .find((candidate) => candidate.getDisplayText() === name);
      const reader = (
        leaf?.view as
          | {
              reader?: {
                whenRendered(pageIndex: number): Promise<unknown>;
              } | null;
            }
          | undefined
      )?.reader;
      if (!leaf || !reader) throw new Error(`No tab shows ${name}`);
      const shownAt = performance.now();
      await app.workspace.revealLeaf(leaf);
      const page = await Promise.race([
        reader.whenRendered(0),
        new Promise((wait) => setTimeout(() => wait(null), 15_000)),
      ]);
      return {
        drawn: page !== null,
        ms: Math.round(performance.now() - shownAt),
      };
    },
    { type: SOURCE_VIEW, name },
  );

const lastOpenEnd = () =>
  inObsidian(() => {
    const lines: unknown[] =
      "zotlitOpenTrace" in window && Array.isArray(window.zotlitOpenTrace)
        ? window.zotlitOpenTrace
        : [];
    const ended = lines
      .filter(
        (line): line is { line: string; outcome: unknown; via: unknown } =>
          typeof line === "object" &&
          line !== null &&
          "line" in line &&
          String(line.line).includes("An open of an attachment ended"),
      )
      .at(-1);
    return ended ? { outcome: ended.outcome, via: ended.via } : null;
  }, undefined);

const savedTrace = async () =>
  writeFile(
    join(e2eResultsDir(), "open-attachment-trace.json"),
    JSON.stringify(
      await inObsidian(
        () => ("zotlitOpenTrace" in window ? window.zotlitOpenTrace : []),
        undefined,
      ),
      null,
      2,
    ),
  );

const closeSourceTabs = () =>
  inObsidian(
    ({ app }, { type }) => {
      for (const leaf of app.workspace.getLeavesOfType(type)) leaf.detach();
    },
    { type: SOURCE_VIEW },
  );

const listsRow = (item: string) =>
  inObsidian(
    (_context, { item }) =>
      document
        .querySelector(`[data-query-papers-row="${item}"]`)
        ?.checkVisibility() === true,
    { item },
  );

describe("Open an attachment on Android", () => {
  let online: OnlineLibrary;
  let cloud: Cloud;

  beforeAll(async () => {
    online = await startOnlineLibrary();
    cloud = online.cloud;
  });

  afterAll(async () => {
    await online?.close();
  });

  it("syncs the online library of a researcher who signs in from the empty Library View and connects Zotero on the account page with no API key after two early returns to Obsidian, opens a PDF from Zotero storage, asks ZotLit Cloud for the connection one time for each return and each start, lists the library and opens the PDF after a start with no network, writes a note with a comment on its page, still has it after a stop and a start with no network, allows edits from the popup of the note when the network is back, has the note in Zotero one time, and hides the library after the sign-out", async ({
    onTestFailed,
  }) => {
    onTestFailed(async () => {
      await capture("account-failure");
      await writeFile(join(e2eResultsDir(), "logcat.txt"), await savedLogcat());
    });
    await prepareVaultWithNoKey(online);
    await signInAndConnectAfterEarlyReturns(cloud, () => {
      cloud.setZotero(online.accountId, {
        userId: ZOTERO.userID,
        userName: ZOTERO.username,
        key: ZOTERO_KEY,
        access: READ_ALL_ACCESS,
      });
    });
    await showLibraryRow(IN_ZOTERO.item);
    await capture("account-library");
    const connected = connectionReads(cloud);
    expect(
      connected,
      "requests for the connection at the sign-in and at each of three returns",
    ).toBe(4);

    await replaceFileHost(online.fileHost);
    await openPdfFromCard(IN_ZOTERO.item);
    await pageShown(
      IN_ZOTERO.name,
      "the ZotLit Reader to show page 1 of the PDF from Zotero storage",
    );
    await capture("account-pdf");

    const comment = "Written with no network";
    const synced = online.zotero.requests();
    await restartObsidian();
    await showLibraryRow(IN_ZOTERO.item);
    await waitForDevice(() => Promise.resolve(online.zotero.requests()), {
      ready: (requests) => requests > synced,
      what: "the restarted Obsidian to sync with Zotero",
      timeoutMs: 60_000,
    });
    expect(
      connectionReads(cloud) - connected,
      "requests for the connection of one start",
    ).toBe(1);

    await online.setNetwork(false);
    try {
      await restartObsidian();
      await showLibraryRow(IN_ZOTERO.item);
      await capture("account-offline");
      await openPdfFromCard(IN_ZOTERO.item);
      await pageShown(IN_ZOTERO.name, "page 1 of the PDF with no network");
      await writeNoteOnPage(IN_ZOTERO.name, comment);
      await capture("note-offline");
      await restartObsidian();
      await showLibraryRow(IN_ZOTERO.item);
      await openPdfFromCard(IN_ZOTERO.item);
      await waitForDevice(() => marksOf(IN_ZOTERO.name), {
        ready: ({ fills }) => Object.keys(fills).length === 1,
        what: "the note to show after a stop and a start with no network",
        timeoutMs: 60_000,
      });
      await capture("note-after-restart");
    } finally {
      await online.setNetwork(true);
    }
    expect(
      online.marksOn(IN_ZOTERO.pdf),
      "no note before the edit access",
    ).toEqual([]);

    await noticeLeaves(m.capability_enable_editing());
    const { fills } = await marksOf(IN_ZOTERO.name);
    await tapMark(Object.keys(fills)[0]!);
    await waitForDevice(() => marksOf(IN_ZOTERO.name), {
      ready: ({ popup }) =>
        popup?.text.includes(m.capability_enable_editing()) ?? false,
      what: "the popup of the note to ask for the edit access",
      timeoutMs: 60_000,
    });
    await popupDrawn();
    await adb([
      "shell",
      "input",
      "tap",
      ...(await pointOf(".zt-pdf-mark-popup *", m.capability_enable_editing())),
    ]);
    await allowOnAccountPage(() => online.allowEdits());
    await waitForDevice(() => Promise.resolve(online.marksOn(IN_ZOTERO.pdf)), {
      ready: (marks) => marks.length > 0,
      what: "the note to be in Zotero",
      timeoutMs: 60_000,
    });
    await capture("note-in-zotero");
    await command("zotlit:sync-online-library");
    await waitForDevice(() => marksOf(IN_ZOTERO.name), {
      ready: ({ fills }) => Object.keys(fills).length === 1,
      what: "one note in the PDF after the sync",
    });
    expect(
      online.marksOn(IN_ZOTERO.pdf),
      "the note is in Zotero one time",
    ).toEqual([{ type: "note", comment }]);
    await closeSourceTabs();

    await signOutFromSettings();
    await waitForDevice(() => listsRow(IN_ZOTERO.item), {
      ready: (listed) => !listed,
      what: "the Library View to hide the library after the sign-out",
    });
    await capture("account-signed-out");
    await closeSourceTabs();
  });

  it("asks a signed-out researcher to sign in, signs in with a code on the stand-in of ZotLit Cloud, opens the PDF that ZotLit Cloud holds in the ZotLit Reader from a tap on the PDF mark of its row with page 1 shown, opens a second paper from the Library View while the first loads in its hidden tab, so both show page 1 and the first at once when its tab is shown, sees there the annotations that Zotero holds, reads the comment and tags of a mark from a tap, sees a new and a changed mark after a sync with the PDF open, selects and copies text of the PDF with a finger, tells the researcher that ZotLit Cloud does not hold the PDF of another item, and downloads, keeps and removes the PDF of an item from its row menu and from the pane menu of its tab, with a hollow check on a downloaded row and a filled one on a kept row, also after a cold start, and shows the new file at the same page in the same tab once a PDF was replaced in Zotero", async ({
    onTestFailed,
  }) => {
    onTestFailed(async () => {
      await capture("failure");
      await savedTrace().catch(() => {});
      await writeFile(
        join(e2eResultsDir(), "open-attachment-tabs.json"),
        JSON.stringify(await sourceTabs().catch(String), null, 2),
      );
      await writeFile(join(e2eResultsDir(), "logcat.txt"), await savedLogcat());
    });

    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(await prepareOnlineLibraryVault(online));
    await showLibraryRow(HELD.item);
    await capture("library");

    await openPdfFromCard(HELD.item);
    await noticeShows(
      m.notice_open_mobile_signed_out(),
      "the signed-out notice after Open PDF",
    );
    await capture("signed-out");
    expect
      .soft(
        await tabsOf(HELD.name),
        "no tab of the PDF after the signed-out notice",
      )
      .toEqual([]);
    await signInFromSignedOutNotice(cloud);

    await showLibraryRow(HELD.item);
    await traceOpens();
    await openPdfFromMark(HELD.item);
    const shown = await waitForDevice(() => tabsOf(HELD.name), {
      ready: (tabs) =>
        tabs.some(
          ({ status, rendered }) => status === "ready" && rendered.includes(0),
        ),
      what: "the ZotLit Reader to show page 1 of the PDF from ZotLit Cloud",
      timeoutMs: 60_000,
    });
    expect.soft(shown, "one tab of the PDF after the sign-in").toHaveLength(1);
    expect(
      shown.find(({ status }) => status === "ready")?.pageCount,
    ).toBeGreaterThan(1);
    await capture("page-1");

    await showLibraryRow(FIRST.item);
    await gateRequests(cloud.apiOrigin, true);
    await openPdfFromMark(FIRST.item);
    await waitForDevice(shownTab, {
      ready: ({ shown }) => shown === SOURCE_VIEW,
      what: "the tab of the first of two papers to open",
    });
    await showLibraryRow(SECOND.item);
    await gateRequests(cloud.apiOrigin, false);
    await waitForDevice(() => openLines("waits for its tab"), {
      ready: (lines) => lines === 1,
      what: "page 1 of the first paper to load while its tab is hidden",
      timeoutMs: 60_000,
    });
    expect
      .soft(
        await deviceMark(FIRST.item),
        "the row of the first paper no longer says it is opening",
      )
      .not.toBe("opening");
    expect
      .soft(
        (await tabsOf(FIRST.name)).map(({ status, rendered }) => ({
          status,
          rendered,
        })),
        "the hidden tab of the first paper draws no page",
      )
      .toEqual([{ status: "loading", rendered: [] }]);
    await openPdfFromMark(SECOND.item);
    await waitForDevice(() => tabsOf(SECOND.name), {
      ready: (tabs) =>
        tabs.some(
          ({ status, rendered }) => status === "ready" && rendered.includes(0),
        ),
      what: "page 1 of the second paper",
      timeoutMs: 60_000,
    });
    await capture("second-page-1");
    await gateRequests(cloud.filesOrigin, true);
    const first = await drawnOnceShown(FIRST.name);
    await gateRequests(cloud.filesOrigin, false);
    await capture("first-page-1");
    expect(
      first.drawn,
      "page 1 of the first paper once its tab is shown, with no answer from the network",
    ).toBe(true);
    expect(
      first.ms,
      "page 1 of the first paper within a short time after its tab is shown",
    ).toBeLessThan(3000);

    const inZotero = Object.values(FIRST_MARKS).map(({ key }) => key);
    const marked = await waitForDevice(() => marksOf(FIRST.name), {
      ready: ({ fills }) => inZotero.every((key) => key in fills),
      what: "page 1 of the first paper to show each mark that Zotero holds",
    });
    expect(Object.keys(marked.fills).toSorted()).toEqual(inZotero.toSorted());
    expect(marked.fills[FIRST_MARKS.commented.key]).toBe(
      FIRST_MARKS.commented.color,
    );
    await capture("marks");

    await tapMark(FIRST_MARKS.commented.key);
    const tapped = await waitForDevice(() => marksOf(FIRST.name), {
      ready: ({ popup }) =>
        popup?.text.includes(FIRST_MARKS.commented.comment) ?? false,
      what: "a tap on a highlight to show its comment",
    });
    expect(tapped.selected).toBe(FIRST_MARKS.commented.key);
    expect(tapped.popup?.text).toContain(FIRST_MARKS.commented.tags[0]);
    expect(
      tapped.popup,
      "the popup of a mark to show its whole comment",
    ).toMatchObject({ cut: false });
    await popupDrawn();
    await capture("mark-comment");

    const change = { color: "#5fb236", comment: "Changed on the desktop" };
    online.addAndChangeMark(change);
    await command("zotlit:sync-online-library");
    const synced = await waitForDevice(() => marksOf(FIRST.name), {
      ready: ({ fills, popup }) =>
        LATER_MARK.key in fills &&
        (popup?.text.includes(change.comment) ?? false),
      what: "a sync to bring a new mark and a changed comment into the open PDF",
      timeoutMs: 60_000,
    });
    expect(synced.fills[FIRST_MARKS.commented.key]).toBe(change.color);
    await capture("marks-synced");

    await tapMark(FIRST_MARKS.ink.key);
    await waitForDevice(() => marksOf(FIRST.name), {
      ready: ({ selected }) => selected === FIRST_MARKS.ink.key,
      what: "a tap on an ink mark to select it",
    });
    await capture("mark-bare");

    const line = "Ten Simple Rules for Better Figures";
    const title = await wordOnScreen(FIRST.name, line, "Simple");
    const body = await wordOnScreen(
      FIRST.name,
      "visualization",
      "visualization",
    );
    const point = ({ left, right, middleY }: typeof title) =>
      `${Math.round((left + right) / 2)} ${Math.round(middleY)}`;
    await adb([
      "shell",
      [
        `input motionevent DOWN ${point(title)}`,
        "sleep 0.8",
        `input motionevent MOVE ${point(body)}`,
        `input motionevent UP ${point(body)}`,
      ].join("; "),
    ]);
    const sentence = await waitForDevice(() => selectedInPdf(FIRST.name), {
      ready: ({ text }) => text !== null,
      what: "a long press to select the opening sentence",
    });
    expect(sentence.text).toBe(
      "Scientific visualization is classically defined as the process of graphically displaying scientific data.",
    );
    await waitForDevice(() => tabsOf(FIRST.name), {
      ready: (tabs) => tabs.some(({ rendered }) => rendered.includes(1)),
      what: "page 2 to draw below the selected sentence after the network returns",
    });
    await adb(["shell", "input", "keyevent", "KEYCODE_BACK"]);
    await noticeLeaves(m.notice_account_signed_in());
    await tap('[data-zpr-part="display"]', "");
    let previousTop = "";
    const [x, y] = await waitForDevice(
      () => pointOf('[role="dialog"][data-detent] .menu-grabber'),
      {
        ready: ([, top]) => {
          const still = top === previousTop;
          previousTop = top;
          return still;
        },
        what: "the Display sheet to finish opening",
      },
    );
    await swipe(
      { x: Number(x), y: Number(y) },
      { x: Number(x), y: Number(y) / 4 },
      600,
    );
    await tap('[aria-labelledby="zpr-display-hold"] button', "Word");
    await tap('[data-zpr-part="panel-close"]', "");
    const touched = await wordOnScreen(FIRST.name, line, "Simple");
    const finger = {
      x: (touched.left + touched.right) / 2,
      y: touched.middleY,
    };
    await swipe(finger, finger, 800);
    const pressed = await waitForDevice(() => selectedInPdf(FIRST.name), {
      ready: ({ text, handle }) => text !== null && handle !== null,
      what: "a long press on a word of the PDF to select it",
    });
    expect(pressed).toMatchObject({
      text: "Simple",
      native: "",
    });
    expect(await openMenu(), "a long press opens no menu").toBeNull();
    const end = await wordOnScreen(FIRST.name, line, "Better");
    const { handle } = pressed;
    const target = (end.left + end.right) / 2 + handle!.fromEnd;
    const at = (x: number) => `${Math.round(x)} ${Math.round(handle!.y)}`;
    // `input swipe` can end some pixels before the target, and Android carries a fast last move past it.
    await adb([
      "shell",
      [
        `input motionevent DOWN ${at(handle!.x)}`,
        `input motionevent MOVE ${at((handle!.x + target) / 2)}`,
        `input motionevent MOVE ${at(target - 2)}`,
        "sleep 0.2",
        `input motionevent MOVE ${at(target)}`,
        "sleep 0.2",
        `input motionevent UP ${at(target)}`,
      ].join("; "),
    ]);
    const quote = "Simple Rules for Better";
    const extended = await waitForDevice(() => selectedInPdf(FIRST.name), {
      ready: ({ text, copy }) => text !== "Simple" && copy !== null,
      what: "a drag of the handle to extend the selection",
    });
    expect(extended.text).toBe(quote);
    await capture("selected-text");
    await watchCopies();
    await adb([
      "shell",
      "input",
      "tap",
      ...[extended.copy!.x, extended.copy!.y].map((value) =>
        String(Math.round(value)),
      ),
    ]);
    await waitForDevice(copies, {
      ready: (texts) => texts.length > 0,
      what: "Copy to copy the selected text",
    });
    expect(await copies()).toEqual([quote]);
    await inObsidian(
      ({ app }, { type, names }) => {
        for (const leaf of app.workspace.getLeavesOfType(type))
          if (names.includes(leaf.getDisplayText())) leaf.detach();
      },
      { type: SOURCE_VIEW, names: [FIRST.name, SECOND.name] },
    );

    await showLibraryRow(ABSENT.item);
    await openPdfFromCard(ABSENT.item);
    await noticeShows(
      m.notice_open_mobile_not_in_cloud(),
      "the notice that ZotLit Cloud does not hold the PDF",
    );
    await capture("not-in-cloud");
    await waitForDevice(sourceTabs, {
      ready: (tabs) => tabs.length === 1 && tabs[0]?.tab === HELD.name,
      what: "the tab of the PDF that ZotLit Cloud does not hold to close, and the tab of the other PDF to stay",
      timeoutMs: 10_000,
    });

    await closeSourceTabs();
    const blank = await besideLibraryView();
    const fromLibrary = await shownTab();
    await holdRequests(cloud.apiOrigin, true);
    await openPdfFromCard(ABSENT.item);
    await waitForDevice(shownTab, {
      ready: ({ shown, stop }) => shown === SOURCE_VIEW && stop,
      what: "the tab of the PDF to show it loading, with Stop",
    });
    await capture("library-loading");
    await stopInShownTab();
    const stoppedInTab = await waitForDevice(shownTab, {
      ready: ({ shown }) => shown !== SOURCE_VIEW,
      what: "the tab of the PDF to close after Stop inside it",
    });
    await capture("library-stopped");
    await holdRequests(cloud.apiOrigin, false);
    await closeTab(blank);
    expect(
      await lastOpenEnd(),
      "the open from the Library View that Stop inside the tab ended",
    ).toEqual({ outcome: "stopped", via: "item" });
    expect(
      stoppedInTab,
      "Stop inside the tab from the Library View shows the Library View",
    ).toEqual(fromLibrary);

    const note = await openNote();
    const before = await noteTab(note);
    await watchNotices();
    await holdRequests(cloud.apiOrigin, true);
    await tapPdfInNote(note, ABSENT);
    await waitForDevice(() => noteTab(note), {
      ready: (tab) => !tab.gone && tab.type === SOURCE_VIEW && tab.stop,
      what: "the tab of the note to show the PDF loading, with Stop",
    });
    await capture("note-loading");
    await inTab(note, "stop");
    const stopped = await waitForDevice(() => noteTab(note), {
      ready: (tab) => tab.gone || tab.type === "markdown",
      what: "the note to come back after Stop inside the tab",
    });
    await capture("note-stopped");
    expect(
      await lastOpenEnd(),
      "the open that Stop inside the tab ended",
    ).toEqual({
      outcome: "stopped",
      via: "target",
    });
    expect(stopped, "the note at its place after Stop inside the tab").toEqual(
      before,
    );
    await holdRequests(cloud.apiOrigin, false);

    await tapPdfInNote(note, HELD);
    await waitForDevice(() => noteTab(note), {
      ready: (tab) =>
        !tab.gone && tab.status === "ready" && tab.rendered.includes(0),
      what: "page 1 of the PDF in the tab of the note",
      timeoutMs: 60_000,
    });
    const notices = await shownNotices();
    expect
      .soft(
        notices.filter((notice) => notice.includes("File name cannot contain")),
        "no notice that takes a PDF link of the Query Block for a note name",
      )
      .toEqual([]);
    await inTab(note, "page-2");
    await waitForDevice(() => noteTab(note), {
      ready: (tab) => !tab.gone && tab.pageIndex === 1,
      what: "page 2 of the PDF",
    });
    await zoomInsidePage2(note);
    const left = await placeInTab(note);
    expect(left, "page 2 at zoom 1.6").toMatchObject({
      pageIndex: 1,
      zoom: 1.6,
    });
    await capture("note-page-2");
    await command("app:go-back");
    const back = await waitForDevice(() => noteTab(note), {
      ready: (tab) => tab.gone || tab.type === "markdown",
      what: "Back to give the note back",
    });
    await capture("note-back");
    expect(back, "the note at its place after Back").toEqual(before);
    const historyBytes = await forwardBytes(note);
    expect(await sourceTabs(), "no PDF view kept after Back").toEqual([]);
    await command("app:go-forward");
    await waitForDevice(() => noteTab(note), {
      ready: (tab) =>
        !tab.gone &&
        tab.type === SOURCE_VIEW &&
        tab.status === "ready" &&
        tab.pageIndex === 1 &&
        tab.rendered.includes(1),
      what: "Forward to show the PDF at page 2",
      timeoutMs: 60_000,
    });
    await capture("note-forward");
    const returned = await placeInTab(note);
    await writeFile(
      join(e2eResultsDir(), "open-attachment-history.json"),
      JSON.stringify(
        {
          before,
          stopped,
          back,
          forwardBytes: historyBytes,
          notices,
          left,
          returned,
          first,
        },
        null,
        2,
      ),
    );
    expect(returned, "Forward to show page 2 at zoom 1.6").toMatchObject({
      pageIndex: 1,
      zoom: 1.6,
    });
    expect(
      Math.abs(returned.top - left.top),
      "Forward to show the place inside page 2 where the PDF was left: the top edge, in PDF units",
    ).toBeLessThan(2);
    expect(
      Math.abs(returned.left - left.left),
      "Forward to show the place inside page 2 where the PDF was left: the left edge, in PDF units",
    ).toBeLessThan(2);

    const download = { title: m.keep_menu_download(), checked: false };
    const remove = { title: m.keep_menu_remove(), checked: false };
    const keep = { title: m.keep_menu_keep(), checked: false };
    const keepChecked = { ...keep, checked: true };

    await showLibraryRow(TO_DOWNLOAD.item);
    await noticeLeaves(m.notice_open_mobile_web_action());
    expect(
      await deviceMark(TO_DOWNLOAD.item),
      "no mark on the row of a PDF that only ZotLit Cloud holds",
    ).toBe(null);
    expect(
      await rowMenu(TO_DOWNLOAD.item),
      "the row menu of a PDF that only ZotLit Cloud holds",
    ).toEqual([download, keep]);
    await capture("keep-row-menu-cloud");
    await chooseInMenu(download.title);
    await markBecomes(
      TO_DOWNLOAD.item,
      "downloaded",
      "Download full PDF to download the PDF and mark its row as downloaded",
    );
    const onDevice = m.keep_notice_done({ count: 1 });
    await noticeShows(onDevice, "the notice that the download ended");
    await noticeLeaves(onDevice);
    expect(await rowMenu(TO_KEEP.item)).toEqual([download, keep]);
    await chooseInMenu(keep.title);
    await markBecomes(
      TO_KEEP.item,
      "kept",
      "Keep on this device to download the PDF and mark its row as kept",
    );
    await pointOf(`[data-query-papers-row="${TO_KEEP.item}"]`);
    await capture("keep-list-marks");
    await restartObsidian();
    await showLibraryRow(TO_KEEP.item);
    await markBecomes(
      TO_KEEP.item,
      "kept",
      "the kept row to show as kept again after a cold start",
    );
    expect(
      await rowMenu(TO_DOWNLOAD.item),
      "the row menu of a downloaded PDF",
    ).toEqual([remove, keep]);
    await capture("keep-row-menu-downloaded");
    await chooseInMenu(remove.title);
    await markBecomes(
      TO_DOWNLOAD.item,
      null,
      "Remove from this device to remove the PDF of an item that is not kept",
    );

    await openPdfFromMark(TO_KEEP.item);
    await waitForDevice(() => tabsOf(TO_KEEP.name), {
      ready: (tabs) =>
        tabs.some(
          ({ status, rendered }) => status === "ready" && rendered.includes(0),
        ),
      what: "page 1 of the kept PDF",
      timeoutMs: 60_000,
    });
    expect(
      await paneMenu(TO_KEEP.name),
      "the pane menu of the tab of a kept PDF",
    ).toEqual([remove, keepChecked]);
    await capture("keep-pane-menu");
    await chooseInMenu(remove.title);
    await noticeShows(
      m.keep_notice_remove_open(),
      "the notice that the PDF stays while its tab is open",
    );
    await capture("keep-remove-open");
    await noticeLeaves(m.keep_notice_remove_open());
    await inObsidian(
      ({ app }, { type, name }) => {
        for (const leaf of app.workspace.getLeavesOfType(type))
          if (leaf.getDisplayText() === name) leaf.detach();
      },
      { type: SOURCE_VIEW, name: TO_KEEP.name },
    );
    await showLibraryRow(TO_KEEP.item);
    await markBecomes(
      TO_KEEP.item,
      "downloaded",
      "Remove from this device with the tab open to stop keeping the item and leave its PDF",
    );
    expect(await rowMenu(TO_KEEP.item)).toEqual([remove, keep]);
    await chooseInMenu(remove.title);
    await markBecomes(
      TO_KEEP.item,
      null,
      "Remove from this device after the tab closed to remove the PDF",
    );

    const replaced = { file: SECOND.file, title: "Held paper, new file" };
    await online.replacePdf(HELD, replaced);
    await showLibraryRow(HELD.item);
    await command("zotlit:sync-online-library");
    await waitForDevice(() => rowText(HELD.item), {
      ready: (text) => text.includes(replaced.title),
      what: "the Library View to list the paper with its replaced PDF",
      timeoutMs: 60_000,
    });
    await openPdfFromMark(HELD.item);
    await waitForDevice(() => tabsOf(HELD.name), {
      ready: (tabs) =>
        tabs.some(
          ({ status, pageCount, rendered }) =>
            status === "ready" &&
            pageCount !== shown[0]?.pageCount &&
            rendered.includes(1),
        ),
      what: "the tab of the PDF to show the new file",
      timeoutMs: 60_000,
    });
    await capture("replaced");
    expect(await tabsOf(HELD.name), "one tab of the replaced PDF").toHaveLength(
      1,
    );
    expect(
      await noteTab(note),
      "the new file at page 2 in the tab of the old one",
    ).toMatchObject({ gone: false, pageIndex: 1 });
    await savedTrace();
  });
});
