import { DateTime } from "effect";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  CLOUD_ORIGINS_KEY,
  SESSION_SECRET_KEY,
} from "@zotlit/account/obsidian/storage.ts";
import { answerCode, startCloud } from "@zotlit/cloud-testing";
import type { Cloud } from "@zotlit/cloud-testing";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { FILE_SYNC_SOURCE_KEY } from "@zotlit/plugin-services/core/attachment-file/file-sync.ts";
import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";
import {
  FakeZoteroApi,
  READ_ALL_ACCESS,
} from "@zotlit/web-library/fake-zotero-api";
import type { FakeZoteroServer } from "@zotlit/web-library/fake-zotero-api/server";
import { startFakeZoteroServer } from "@zotlit/web-library/fake-zotero-api/server";

import {
  adb,
  inObsidian,
  reverse,
  savedLogcat,
  screenshot,
  topActivity,
  waitForDevice,
} from "./android.ts";

import { e2eResultsDir } from "#results-dir.ts";

const workspaceRoot = await getWorkspaceRoot(import.meta.dirname);
const assetOf = (name: string) =>
  join(
    workspaceRoot,
    `packages/scripts/lib/fixture/assets/${name}/${name}.pdf`,
  );
const PDF_PATH = assetOf("wilson-2014");
const RESEARCHER = { email: "reader@zotlit.test", password: "a reader's pass" };
const PLAN_UNTIL = DateTime.makeUnsafe("2099-06-15T12:00:00Z");
const ZOTERO = { userID: 7_700_101, username: "e2e-reader" } as const;
const ZOTERO_KEY = "e2e0000000000000000000r4";
const HELD = {
  item: "R4HELD22",
  pdf: "R4PDF222",
  name: "Wilson 2014.pdf",
  title: "Held paper",
};
const ABSENT = {
  item: "R4GAP222",
  pdf: "R4MISS22",
  name: "Absent 2020.pdf",
  title: "Absent paper",
};
const FIRST = {
  item: "R4FRST22",
  pdf: "R4PDF333",
  name: "Rougier 2014.pdf",
  title: "First paper of two",
  file: assetOf("rougier-2014"),
};
const SECOND = {
  item: "R4SCND22",
  pdf: "R4PDF444",
  name: "Sandve 2013.pdf",
  title: "Second paper of two",
  file: assetOf("sandve-2013"),
};
const TO_KEEP = {
  item: "R4XKEP22",
  pdf: "R4PDF555",
  name: "Ioannidis 2005.pdf",
  title: "Paper to keep",
  file: assetOf("ioannidis-2005"),
};
const TO_DOWNLOAD = {
  item: "R4XDWN22",
  pdf: "R4PDF666",
  name: "Sakimas 2020.pdf",
  title: "Paper to download",
  file: assetOf("sakimas-song"),
};
const SOURCE_VIEW = "zotlit-pdf-source";
const CUSTOM_TAB =
  "com.android.chrome/org.chromium.chrome.browser.customtabs.CustomTabActivity";
const OBSIDIAN = "md.obsidian/.MainActivity";
const SETUP_FILE = ".obsidian/plugins/zotlit/mobile-fixture-setup.json";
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

const portOf = (origin: string) => new URL(origin).port;

function libraryOf(api: FakeZoteroApi) {
  const added = "2026-12-01T10:00:00Z";
  for (const { item, pdf, name, title } of [
    HELD,
    ABSENT,
    FIRST,
    SECOND,
    TO_KEEP,
    TO_DOWNLOAD,
  ]) {
    api.user.putItem({
      key: item,
      itemType: "journalArticle",
      title,
      creators: [
        { creatorType: "author", firstName: "Ada", lastName: "Reader" },
      ],
      date: "2014",
      tags: [],
      collections: [],
      relations: {},
      dateAdded: added,
      dateModified: added,
    });
    api.user.putItem({
      key: pdf,
      itemType: "attachment",
      parentItem: item,
      linkMode: "imported_file",
      title: "Full Text PDF",
      contentType: "application/pdf",
      charset: "",
      filename: name,
      md5: null,
      mtime: null,
      tags: [],
      relations: {},
      dateAdded: added,
      dateModified: added,
    });
  }
}

const notices = () =>
  inObsidian(
    () =>
      Array.from(document.querySelectorAll<HTMLElement>(".notice"), (notice) =>
        notice.textContent.trim(),
      ),
    undefined,
  );

const noticeShows = (text: string, what: string) =>
  waitForDevice(notices, {
    ready: (shown) => shown.some((notice) => notice.includes(text)),
    what,
  });

const pressInNotice = (text: string, label: string) =>
  inObsidian(
    (_context, { text, label }) => {
      const notice = Array.from(
        document.querySelectorAll<HTMLElement>(".notice"),
      ).find((candidate) => candidate.textContent.includes(text));
      const button = Array.from(
        notice?.querySelectorAll<HTMLElement>('[role="button"]') ?? [],
      ).find((candidate) => candidate.textContent.trim() === label);
      if (!button) throw new Error(`The notice "${text}" has no ${label}`);
      button.click();
    },
    { text, label },
  );

const signInDialog = (ready: (state: string) => boolean, what: string) =>
  waitForDevice(
    () =>
      inObsidian(() => {
        const el = document.querySelector<HTMLElement>("[data-zotlit-sign-in]");
        return {
          state: el?.getAttribute("data-state") ?? "closed",
          code: el?.querySelector("[data-sign-in-code]")?.textContent ?? "",
        };
      }, undefined),
    { ready: ({ state }) => ready(state), what },
  );

const pressInDialog = (label: string) =>
  inObsidian(
    (_context, { label }) => {
      const button = Array.from(
        document.querySelectorAll<HTMLElement>("[data-zotlit-sign-in] button"),
      ).find((candidate) => candidate.textContent === label);
      if (!button) throw new Error(`The Sign-in dialog has no ${label}`);
      button.click();
    },
    { label },
  );

const showLibraryRow = (item: string) =>
  waitForDevice(
    () =>
      inObsidian(
        ({ app }, { item }) => {
          const [leaf] = app.workspace.getLeavesOfType("zotlit-library");
          if (leaf) void app.workspace.revealLeaf(leaf);
          else app.commands.executeCommandById("zotlit:open-library-view");
          return (
            document.querySelector(`[data-query-papers-row="${item}"]`) !== null
          );
        },
        { item },
      ),
    {
      ready: (shown) => shown,
      what: `the Library View to list the item ${item} of the online library`,
      timeoutMs: 180_000,
    },
  );

const openPdfFromCard = (item: string) =>
  inObsidian(
    async (_context, { item }) => {
      const row = document.querySelector<HTMLElement>(
        `[data-query-papers-row="${item}"] [tabindex]`,
      );
      if (!row) throw new Error(`The Library View shows no row ${item}`);
      row.click();
      for (let attempt = 0; attempt < 40; attempt++) {
        const button = document.querySelector<HTMLElement>(
          '[data-library-card-action="pdf"]',
        );
        if (button && row.getAttribute("aria-current") === "true") {
          button.click();
          return;
        }
        await new Promise((wait) => setTimeout(wait, 250));
      }
      throw new Error(`The Reading Card of ${item} offers no Open PDF`);
    },
    { item },
  );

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

const sourceTabs = () =>
  inObsidian(
    ({ app }, { type }) =>
      app.workspace.getLeavesOfType(type).map((leaf) => {
        const view = leaf.view as {
          reader?: {
            state: { get(): { status: string; pageCount: number } };
            renderedPages(): readonly { pageIndex: number }[];
          } | null;
        };
        const reader = view.reader ?? null;
        return {
          tab: leaf.getDisplayText(),
          text:
            leaf.view.containerEl
              .querySelector('[data-zpr-part="source-status"]')
              ?.textContent.trim() ?? null,
          status: reader?.state.get().status ?? null,
          pageCount: reader?.state.get().pageCount ?? 0,
          rendered:
            reader?.renderedPages().map(({ pageIndex }) => pageIndex) ?? [],
        };
      }),
    { type: SOURCE_VIEW },
  );

const tabsOf = async (name: string) =>
  (await sourceTabs()).filter(({ tab }) => tab === name);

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

const keepEntries = () =>
  inObsidian(
    (_context, { titles }) => {
      const menu = document.querySelector<HTMLElement>(".menu");
      if (!menu) return null;
      const checked = new Set(
        Array.from(
          menu.querySelectorAll<HTMLElement>(".mod-checked"),
          (entry) => entry.innerText.trim(),
        ),
      );
      return menu.innerText
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => titles.includes(line))
        .map((title) => ({ title, checked: checked.has(title) }));
    },
    { titles: KEEP_ENTRIES },
  );

const menuShown = async (what: string) => {
  const entries = await waitForDevice(keepEntries, {
    ready: (shown) => shown !== null && shown.length > 0,
    what,
  });
  let last = "";
  await waitForDevice(() => pointOf(".menu *", entries?.[0]?.title ?? null), {
    ready: (point) => {
      const still = point.join() === last;
      last = point.join();
      return still;
    },
    what: `${what}, with its entries in view and still`,
  });
  return entries;
};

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
  const [x, y] = await pointOf(".menu *", title);
  await adb(["shell", "input", "tap", x, y]);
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

describe("Open an attachment on Android", () => {
  let cloud: Cloud;
  let zotero: FakeZoteroServer;
  let accountId = "";

  beforeAll(async () => {
    cloud = await startCloud({ codeIntervalSeconds: 1 });
    accountId = (
      await cloud.createAccount({ ...RESEARCHER, planUntil: PLAN_UNTIL })
    ).id;
    for (const { pdf, name, file } of [
      { ...HELD, file: PDF_PATH },
      FIRST,
      SECOND,
      TO_KEEP,
      TO_DOWNLOAD,
    ])
      cloud.putFile(accountId, {
        key: pdf,
        name,
        bytes: new Uint8Array(await readFile(file)),
      });
    const api = new FakeZoteroApi(ZOTERO);
    api.addKey(ZOTERO_KEY, READ_ALL_ACCESS);
    libraryOf(api);
    zotero = await startFakeZoteroServer(api);
    for (const port of [
      portOf(cloud.accountOrigin),
      portOf(cloud.apiOrigin),
      portOf(cloud.filesOrigin),
      String(zotero.port),
    ])
      await reverse(port);
  });

  afterAll(async () => {
    await zotero?.close();
    await cloud?.stop();
  });

  it("asks a signed-out researcher to sign in, signs in with a code on the stand-in of ZotLit Cloud, opens the PDF that ZotLit Cloud holds in the ZotLit Reader from a tap on the PDF mark of its row with page 1 shown, opens a second paper from the Library View while the first loads in its hidden tab, so both show page 1 and the first at once when its tab is shown, tells the researcher that ZotLit Cloud does not hold the PDF of another item, and downloads, keeps and removes the PDF of an item from its row menu and from the pane menu of its tab, with a hollow check on a downloaded row and a filled one on a kept row", async ({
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
    const kept = await inObsidian(
      ({ app }, { keys }) =>
        keys.map((key): [string, unknown] => [key, app.loadLocalStorage(key)]),
      { keys: [CLOUD_ORIGINS_KEY, FILE_SYNC_SOURCE_KEY] },
    );
    cleanup.defer(() =>
      inObsidian(
        async ({ app }, { kept, sessionKey, setupFile }) => {
          const session = app.loadLocalStorage(sessionKey);
          if (typeof session === "string")
            app.secretStorage.setSecret(session, "");
          for (const [key, value] of kept) app.saveLocalStorage(key, value);
          if (await app.vault.adapter.exists(setupFile))
            await app.vault.adapter.remove(setupFile);
          await app.plugins.disablePlugin("zotlit");
          await app.plugins.enablePlugin("zotlit");
        },
        { kept, sessionKey: SESSION_SECRET_KEY, setupFile: SETUP_FILE },
      ),
    );
    await inObsidian(
      async (
        { app },
        { originsKey, origins, marker, sourceKey, setupFile },
      ) => {
        app.saveLocalStorage(originsKey, origins);
        app.saveLocalStorage(sourceKey, "zotlit-cloud");
        await app.vault.adapter.write(setupFile, JSON.stringify(marker));
        await app.plugins.disablePlugin("zotlit");
        await app.plugins.enablePlugin("zotlit");
      },
      {
        originsKey: CLOUD_ORIGINS_KEY,
        origins: {
          accountOrigin: cloud.accountOrigin,
          apiOrigin: cloud.apiOrigin,
        },
        marker: { address: zotero.url, key: ZOTERO_KEY, reset: true },
        sourceKey: FILE_SYNC_SOURCE_KEY,
        setupFile: SETUP_FILE,
      },
    );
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
    await pressInNotice(
      m.notice_open_mobile_signed_out(),
      m.settings_account_sign_in_action(),
    );
    await waitForDevice(topActivity, {
      ready: (top) => top === CUSTOM_TAB,
      what: "the sign-in page of the stand-in to open in the in-app browser",
    });
    await adb(["shell", "input", "keyevent", "KEYCODE_BACK"]);
    await waitForDevice(topActivity, {
      ready: (top) => top === OBSIDIAN,
      what: "Obsidian to come back after Back in the in-app browser",
    });
    await signInDialog(
      (state) => state === "waiting",
      "the Sign-in dialog to offer a sign-in with a code",
    );
    await pressInDialog(m.account_sign_in_use_code_action());
    const { code } = await signInDialog(
      (state) => state === "code",
      "the Sign-in dialog to show a code",
    );
    await answerCode(cloud.accountOrigin, code, RESEARCHER);
    await signInDialog(
      (state) => state === "closed",
      "the Sign-in dialog to close once the stand-in accepts the code",
    );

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
    await holdRequests(cloud.filesOrigin, true);
    const first = await drawnOnceShown(FIRST.name);
    await holdRequests(cloud.filesOrigin, false);
    await capture("first-page-1");
    expect(
      first.drawn,
      "page 1 of the first paper once its tab is shown, with no answer from the network",
    ).toBe(true);
    expect(
      first.ms,
      "page 1 of the first paper within a short time after its tab is shown",
    ).toBeLessThan(3000);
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

    await inObsidian(
      ({ app }, { type }) => {
        for (const leaf of app.workspace.getLeavesOfType(type)) leaf.detach();
      },
      { type: SOURCE_VIEW },
    );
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
      "Download now to download the PDF and mark its row as downloaded",
    );
    expect(await rowMenu(TO_KEEP.item)).toEqual([download, keep]);
    await chooseInMenu(keep.title);
    await markBecomes(
      TO_KEEP.item,
      "kept",
      "Keep on this device to download the PDF and mark its row as kept",
    );
    await pointOf(`[data-query-papers-row="${TO_KEEP.item}"]`);
    await capture("keep-list-marks");
    expect(
      await rowMenu(TO_DOWNLOAD.item),
      "the row menu of a downloaded PDF",
    ).toEqual([remove, keep]);
    await capture("keep-row-menu-downloaded");
    await chooseInMenu(remove.title);
    await markBecomes(
      TO_DOWNLOAD.item,
      null,
      "Remove download to remove the PDF of an item that is not kept",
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
      "Remove download with the tab open to stop keeping the item and leave its PDF",
    );
    expect(await rowMenu(TO_KEEP.item)).toEqual([remove, keep]);
    await chooseInMenu(remove.title);
    await markBecomes(
      TO_KEEP.item,
      null,
      "Remove download after the tab closed to remove the PDF",
    );
    await savedTrace();
  });
});
