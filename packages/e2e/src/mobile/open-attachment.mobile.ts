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
const PDF_PATH = join(
  workspaceRoot,
  "packages/scripts/lib/fixture/assets/wilson-2014/wilson-2014.pdf",
);
const RESEARCHER = { email: "reader@zotlit.test", password: "a reader's pass" };
const PLAN_UNTIL = DateTime.toDateUtc(
  DateTime.makeUnsafe("2099-06-15T12:00:00Z"),
);
const ZOTERO = { userID: 7_700_101, username: "e2e-reader" } as const;
const ZOTERO_KEY = "e2e0000000000000000000r4";
const HELD = { item: "R4HELD22", pdf: "R4PDF222", name: "Wilson 2014.pdf" };
const ABSENT = { item: "R4GAP222", pdf: "R4MISS22", name: "Absent 2020.pdf" };
const SOURCE_VIEW = "zotlit-pdf-source";
const CUSTOM_TAB =
  "com.android.chrome/org.chromium.chrome.browser.customtabs.CustomTabActivity";
const OBSIDIAN = "md.obsidian/.MainActivity";
const SETUP_FILE = ".obsidian/plugins/zotlit/mobile-fixture-setup.json";

const capture = (name: string) =>
  screenshot(join(e2eResultsDir(), `open-attachment-${name}.png`));

const portOf = (origin: string) => new URL(origin).port;

function libraryOf(api: FakeZoteroApi) {
  const added = "2026-12-01T10:00:00Z";
  for (const [index, { item, pdf, name }] of [HELD, ABSENT].entries()) {
    api.user.putItem({
      key: item,
      itemType: "journalArticle",
      title: index === 0 ? "Held paper" : "Absent paper",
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
    cloud.putFile(accountId, {
      key: HELD.pdf,
      name: HELD.name,
      bytes: new Uint8Array(await readFile(PDF_PATH)),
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

  it("asks a signed-out researcher to sign in, signs in with a code on the stand-in of ZotLit Cloud, opens the PDF that ZotLit Cloud holds in the ZotLit Reader with page 1 shown, and tells the researcher that ZotLit Cloud does not hold the PDF of another item", async ({
    onTestFailed,
  }) => {
    onTestFailed(async () => {
      await capture("failure");
      await savedTrace().catch(() => {});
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
    await openPdfFromCard(HELD.item);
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
    await savedTrace();
  });
});
