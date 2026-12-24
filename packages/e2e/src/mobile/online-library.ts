import { DateTime } from "effect";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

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
  FAKE_FILE_HOST,
  FakeZoteroApi,
  READ_ALL_ACCESS,
} from "@zotlit/web-library/fake-zotero-api";
import type { FakeZoteroServer } from "@zotlit/web-library/fake-zotero-api/server";
import { startFakeZoteroServer } from "@zotlit/web-library/fake-zotero-api/server";

import {
  adb,
  inObsidian,
  reverse,
  topActivity,
  waitForDevice,
} from "./android.ts";

const workspaceRoot = await getWorkspaceRoot(import.meta.dirname);
const assetOf = (name: string) =>
  join(
    workspaceRoot,
    `packages/scripts/lib/fixture/assets/${name}/${name}.pdf`,
  );
export const PDF_PATH = assetOf("wilson-2014");
export const RESEARCHER = {
  email: "reader@zotlit.test",
  password: "a reader's pass",
};
export const PLAN_UNTIL = DateTime.makeUnsafe("2099-06-15T12:00:00Z");
export const ZOTERO = { userID: 7_700_101, username: "e2e-reader" } as const;
export const ZOTERO_KEY = "e2e0000000000000000000r4";
export const ZOTERO_EDIT_KEY = "e2e0000000000000000000w4";
const EDIT_ALL_ACCESS = {
  user: { library: true, notes: true, files: true, write: true },
  groups: { all: { library: true, write: true } },
} as const;
export const HELD = {
  item: "R4HELD22",
  pdf: "R4PDF222",
  name: "Wilson 2014.pdf",
  title: "Held paper",
};
export const ABSENT = {
  item: "R4GAP222",
  pdf: "R4MISS22",
  name: "Absent 2020.pdf",
  title: "Absent paper",
};
export const FIRST = {
  item: "R4FRST22",
  pdf: "R4PDF333",
  name: "Rougier 2014.pdf",
  title: "First paper of two",
  file: assetOf("rougier-2014"),
};
interface ZoteroMark {
  key: string;
  type: "highlight" | "underline" | "note" | "text" | "image" | "ink";
  color: string;
  position: object;
  text?: string;
  comment?: string;
  tags?: readonly string[];
}

export const FIRST_MARKS = {
  commented: {
    key: "R4MKHGH2",
    type: "highlight",
    color: "#2ea8e5",
    text: "Identify Your Message",
    comment: "The first rule",
    tags: ["figures"],
    position: { rects: [[265.833, 611.202, 374.503, 620.019]] },
  },
  underlined: {
    key: "R4MKUND2",
    type: "underline",
    color: "#ff6666",
    text: "Scientific visualization is classically defined",
    position: {
      rects: [
        [67.011, 612.638, 211.485, 620.77],
        [58.054, 601.98, 211.489, 610.112],
      ],
    },
  },
  note: {
    key: "R4MKNTE2",
    type: "note",
    color: "#ffd400",
    comment: "Ask about this",
    position: { rects: [[566.901, 598.393, 588.901, 620.393]] },
  },
  typed: {
    key: "R4MKTXT2",
    type: "text",
    color: "#a28ae5",
    comment: "Making figures is hard",
    position: {
      fontSize: 14,
      rotation: 0,
      rects: [[398.804, 685.107, 560.804, 702.107]],
    },
  },
  image: {
    key: "R4MKMGE2",
    type: "image",
    color: "#5fb236",
    position: { rects: [[60, 60, 300, 160]] },
  },
  ink: {
    key: "R4MKNKK2",
    type: "ink",
    color: "#f19837",
    position: {
      width: 4,
      paths: [[66, 674, 120, 660, 200, 674]],
    },
  },
} as const satisfies Record<string, ZoteroMark>;
export const LATER_MARK = {
  key: "R4MKNEW2",
  type: "highlight",
  color: "#ffd400",
  text: "Scientific visualization",
  position: { rects: [[58.054, 591.321, 153.781, 599.454]] },
} as const satisfies ZoteroMark;
export const SECOND = {
  item: "R4SCND22",
  pdf: "R4PDF444",
  name: "Sandve 2013.pdf",
  title: "Second paper of two",
  file: assetOf("sandve-2013"),
};
export const TO_KEEP = {
  item: "R4XKEP22",
  pdf: "R4PDF555",
  name: "Ioannidis 2005.pdf",
  title: "Paper to keep",
  file: assetOf("ioannidis-2005"),
};
export const TO_DOWNLOAD = {
  item: "R4XDWN22",
  pdf: "R4PDF666",
  name: "Sakimas 2020.pdf",
  title: "Paper to download",
  file: assetOf("sakimas-song"),
};
export const IN_ZOTERO = {
  item: "R4STRG22",
  pdf: "R4PDF777",
  name: "Wilson 2014 in Zotero.pdf",
  title: "Paper in Zotero storage",
};
export const CUSTOM_TAB =
  "com.android.chrome/org.chromium.chrome.browser.customtabs.CustomTabActivity";
export const OBSIDIAN = "md.obsidian/.MainActivity";
const WEB_API_URL_KEY = "zotlit-zotero-web-api-url";
export const SETUP_FILE = ".obsidian/plugins/zotlit/mobile-fixture-setup.json";

const portOf = (origin: string) => new URL(origin).port;

const added = "2026-12-01T10:00:00Z";

const markItem = ({
  key,
  type,
  color,
  position,
  text,
  comment = "",
  tags = [],
}: ZoteroMark) => ({
  key,
  itemType: "annotation",
  parentItem: FIRST.pdf,
  annotationType: type,
  ...(text !== undefined && { annotationText: text }),
  annotationComment: comment,
  annotationColor: color,
  annotationPageLabel: "1",
  annotationSortIndex: "00000|000000|00000",
  annotationPosition: JSON.stringify({ pageIndex: 0, ...position }),
  tags: tags.map((tag) => ({ tag })),
  relations: {},
  dateAdded: added,
  dateModified: added,
});

function libraryOf(api: FakeZoteroApi) {
  for (const { item, pdf, name, title } of [
    HELD,
    ABSENT,
    FIRST,
    SECOND,
    TO_KEEP,
    TO_DOWNLOAD,
    IN_ZOTERO,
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
  for (const mark of Object.values(FIRST_MARKS))
    api.user.putItem(markItem(mark));
}

/** The stand-in cannot serve the https address of Zotero's file host to the phone. */
async function startFileHost(api: FakeZoteroApi) {
  const server = createServer((incoming, outgoing) => {
    const { method, url } = incoming;
    void api
      .handle(new Request(`${FAKE_FILE_HOST}${url}`, { method }))
      .then(async (answer) => {
        outgoing.writeHead(answer.status, Object.fromEntries(answer.headers));
        outgoing.end(Buffer.from(await answer.arrayBuffer()));
      });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => new Promise((done) => server.close(done)),
  };
}

/** Sends Obsidian's requests for Zotero's file host to the stand-in. */
export const replaceFileHost = (to: string) =>
  inObsidian(
    (_context, { host, to }) => {
      type Send = (
        plugin: string,
        method: string,
        options?: { url?: unknown },
      ) => Promise<unknown>;
      const capacitor = Reflect.get(window, "Capacitor") as {
        nativePromise: Send;
      };
      const send = capacitor.nativePromise.bind(capacitor);
      capacitor.nativePromise = (plugin, method, options) =>
        send(
          plugin,
          method,
          typeof options?.url === "string" && options.url.startsWith(host)
            ? { ...options, url: to + options.url.slice(host.length) }
            : options,
        );
    },
    { host: FAKE_FILE_HOST, to },
  );

export interface OnlineLibrary {
  cloud: Cloud;
  zotero: FakeZoteroServer;
  fileHost: string;
  accountId: string;
  setNetwork(on: boolean): Promise<void>;
  replacePdf(
    paper: { item: string; pdf: string; name: string },
    next: { file: string; title: string },
  ): Promise<void>;
  addAndChangeMark(change: { color: string; comment: string }): void;
  allowEdits(): void;
  marksOn(pdf: string): { type: unknown; comment: unknown }[];
  close(): Promise<void>;
}

export async function startOnlineLibrary(): Promise<OnlineLibrary> {
  const cloud = await startCloud({ codeIntervalSeconds: 1 });
  let zotero: FakeZoteroServer | undefined;
  let fileHost: Awaited<ReturnType<typeof startFileHost>> | undefined;
  try {
    const accountId = (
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
    const stored = await readFile(PDF_PATH);
    api.user.updateItem(
      IN_ZOTERO.pdf,
      { md5: createHash("md5").update(stored).digest("hex"), mtime: 1 },
      { file: { size: stored.byteLength, bytes: new Uint8Array(stored) } },
    );
    zotero = await startFakeZoteroServer(api);
    fileHost = await startFileHost(api);
    const ports = [
      cloud.accountOrigin,
      cloud.apiOrigin,
      cloud.filesOrigin,
      zotero.url,
      fileHost.origin,
    ].map(portOf);
    for (const port of ports) await reverse(port);
    return {
      cloud,
      zotero,
      fileHost: fileHost.origin,
      accountId,
      setNetwork: async (on) => {
        await adb([
          "shell",
          "cmd",
          "connectivity",
          "airplane-mode",
          on ? "disable" : "enable",
        ]);
        for (const port of ports)
          await (on
            ? reverse(port)
            : adb(["reverse", "--remove", `tcp:${port}`]));
      },
      replacePdf: async ({ item, pdf, name }, { file, title }) => {
        const { md5 } = cloud.putFile(accountId, {
          key: pdf,
          name,
          bytes: new Uint8Array(await readFile(file)),
        });
        api.user.updateItem(pdf, { md5, mtime: 1 });
        api.user.updateItem(item, { title });
      },
      addAndChangeMark: ({ color, comment }) => {
        api.user.putItem(markItem(LATER_MARK));
        api.user.updateItem(FIRST_MARKS.commented.key, {
          annotationColor: color,
          annotationComment: comment,
        });
      },
      allowEdits: () => {
        api.addKey(ZOTERO_EDIT_KEY, EDIT_ALL_ACCESS);
        cloud.setZotero(accountId, {
          userId: ZOTERO.userID,
          userName: ZOTERO.username,
          key: ZOTERO_EDIT_KEY,
          access: EDIT_ALL_ACCESS,
        });
      },
      marksOn: (pdf) =>
        [...api.user.items.values()]
          .map(({ data }) => data)
          .filter(
            ({ itemType, parentItem }) =>
              itemType === "annotation" && parentItem === pdf,
          )
          .map(({ annotationType, annotationComment }) => ({
            type: annotationType,
            comment: annotationComment,
          })),
      close: async () => {
        await fileHost?.close();
        await zotero?.close();
        await cloud.stop();
      },
    };
  } catch (error) {
    await fileHost?.close();
    await zotero?.close().catch(() => undefined);
    await cloud.stop().catch(() => undefined);
    throw error;
  }
}

const notices = () =>
  inObsidian(
    ({ all }) => all(".notice").map((notice) => notice.textContent.trim()),
    undefined,
  );

export const noticeShows = (text: string, what: string) =>
  waitForDevice(notices, {
    ready: (shown) => shown.some((notice) => notice.includes(text)),
    what,
  });

const pressInNotice = (text: string, label: string) =>
  inObsidian(
    ({ all }, { text, label }) => {
      const notice = all(".notice").find((candidate) =>
        candidate.textContent.includes(text),
      );
      const button = Array.from(
        notice?.querySelectorAll<HTMLElement>('[role="button"]') ?? [],
      ).find((candidate) => candidate.textContent.trim() === label);
      if (!button) throw new Error(`The notice "${text}" has no ${label}`);
      button.click();
    },
    { text, label },
  );

export const signInDialog = (ready: (state: string) => boolean, what: string) =>
  waitForDevice(
    () =>
      inObsidian(({ all }) => {
        const [el] = all("[data-zotlit-sign-in]");
        return {
          state: el?.getAttribute("data-state") ?? "closed",
          code: el?.querySelector("[data-sign-in-code]")?.textContent ?? "",
        };
      }, undefined),
    { ready: ({ state }) => ready(state), what },
  );

const pressInDialog = (label: string) =>
  inObsidian(
    ({ all }, { label }) => {
      const button = all("[data-zotlit-sign-in] button").find(
        (candidate) => candidate.textContent === label,
      );
      if (!button) throw new Error(`The Sign-in dialog has no ${label}`);
      button.click();
    },
    { label },
  );

export const showLibraryRow = (item: string) =>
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

export const openPdfFromCard = (item: string) =>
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

export async function signInFromSignedOutNotice(cloud: Cloud): Promise<void> {
  await pressInNotice(
    m.notice_open_mobile_signed_out(),
    m.settings_account_sign_in_action(),
  );
  await signInWithCode(cloud);
}

const openZotLitSettings = () =>
  inObsidian(({ app }) => {
    app.setting.open();
    app.setting.openTabById("zotlit");
  }, undefined);

const pressInSettings = (rowName: string, label: string) =>
  waitForDevice(
    () =>
      inObsidian(
        ({ all }, { rowName, label }) => {
          const row = all(".setting-item").find(
            (candidate) =>
              candidate.querySelector(".setting-item-name")?.textContent ===
              rowName,
          );
          const button = Array.from(row?.querySelectorAll("button") ?? []).find(
            (candidate) => candidate.textContent === label,
          );
          button?.click();
          return button !== undefined;
        },
        { rowName, label },
      ),
    {
      ready: (pressed) => pressed,
      what: `the ZotLit settings to offer ${label} in the row ${rowName}`,
    },
  );

const closeSettings = () =>
  inObsidian(({ app }) => {
    app.setting.close();
  }, undefined);

export const connectionReads = (cloud: Cloud): number =>
  cloud
    .apiRequests()
    .filter((request) => request === "GET /v1/zotero_connection").length;

export async function signInAndConnectAfterEarlyReturns(
  cloud: Cloud,
  connect: () => void,
): Promise<void> {
  await inObsidian(({ app }) => {
    app.commands.executeCommandById("zotlit:open-library-view");
  }, undefined);
  await waitForDevice(
    () =>
      inObsidian(({ app }) => {
        if (!app.setting.isOpen)
          document
            .querySelector<HTMLElement>(
              '[data-library-not-found="list"] button',
            )
            ?.click();
        return app.setting.isOpen;
      }, undefined),
    {
      ready: (open) => open,
      what: "the Library View of a signed-out researcher to open the settings",
    },
  );
  await pressInSettings(
    m.settings_online_status_name(),
    m.settings_account_sign_in_action(),
  );
  await signInWithCode(cloud);
  await pressInSettings(
    m.settings_online_status_name(),
    m.settings_online_connect_action(),
  );
  await waitForDevice(topActivity, {
    ready: (top) => top === CUSTOM_TAB,
    what: "the account page to open in the in-app browser",
  });
  const signedIn = connectionReads(cloud);
  const readAtReturn = (visit: number) =>
    waitForDevice(() => Promise.resolve(connectionReads(cloud) - signedIn), {
      ready: (reads) => reads === visit,
      what: `one request for the connection at return ${visit}`,
    });
  await leaveInAppBrowser("Obsidian to come back from the account page");
  await readAtReturn(1);
  await visitAnotherApp();
  await readAtReturn(2);
  await visitAnotherApp(connect);
  await readAtReturn(3);
  await closeSettings();
}

async function visitAnotherApp(there = () => {}): Promise<void> {
  await adb(["shell", "input", "keyevent", "KEYCODE_HOME"]);
  await waitForDevice(
    () => inObsidian(() => document.visibilityState, undefined),
    {
      ready: (state) => state === "hidden",
      what: "another app to cover Obsidian",
    },
  );
  there();
  await adb(["shell", "am", "start", "-n", OBSIDIAN]);
  await waitForDevice(topActivity, {
    ready: (top) => top === OBSIDIAN,
    what: "Obsidian to come back from another app",
  });
}

export async function allowOnAccountPage(allow: () => void): Promise<void> {
  await waitForDevice(topActivity, {
    ready: (top) => top === CUSTOM_TAB,
    what: "the account page to open in the in-app browser",
  });
  allow();
  await leaveInAppBrowser("Obsidian to come back with the edit access");
}

export async function signOutFromSettings(): Promise<void> {
  await openZotLitSettings();
  await pressInSettings(
    m.settings_account_name(),
    m.settings_account_sign_out_action(),
  );
  await waitForDevice(topActivity, {
    ready: (top) => top === CUSTOM_TAB,
    what: "the sign-out page of the stand-in to open in the in-app browser",
  });
  await leaveInAppBrowser("Obsidian to come back after the sign-out");
  await closeSettings();
}

async function leaveInAppBrowser(what: string): Promise<void> {
  await waitForDevice(
    () => inObsidian(() => document.visibilityState, undefined),
    {
      ready: (state) => state === "hidden",
      what: "the in-app browser to cover Obsidian",
    },
  );
  await adb(["shell", "input", "keyevent", "KEYCODE_BACK"]);
  await waitForDevice(topActivity, {
    ready: (top) => top === OBSIDIAN,
    what,
  });
}

async function signInWithCode(cloud: Cloud): Promise<void> {
  await waitForDevice(topActivity, {
    ready: (top) => top === CUSTOM_TAB,
    what: "the sign-in page of the stand-in to open in the in-app browser",
  });
  await leaveInAppBrowser(
    "Obsidian to come back after Back in the in-app browser",
  );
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
}

export const prepareVaultWithNoKey = ({
  cloud,
  zotero,
}: Pick<OnlineLibrary, "cloud" | "zotero">) =>
  inObsidian(
    async ({ app }, { stored }) => {
      for (const [key, value] of stored) app.saveLocalStorage(key, value);
      await app.plugins.disablePlugin("zotlit");
      await app.plugins.enablePlugin("zotlit");
    },
    {
      stored: [
        [
          CLOUD_ORIGINS_KEY,
          { accountOrigin: cloud.accountOrigin, apiOrigin: cloud.apiOrigin },
        ],
        [WEB_API_URL_KEY, zotero.url],
        [FILE_SYNC_SOURCE_KEY, "zotero-storage"],
      ] satisfies [string, unknown][],
    },
  );

export async function prepareOnlineLibraryVault({
  cloud,
  zotero,
}: Pick<OnlineLibrary, "cloud" | "zotero">): Promise<() => Promise<void>> {
  const kept = await inObsidian(
    ({ app }, { keys }) =>
      keys.map((key): [string, unknown] => [key, app.loadLocalStorage(key)]),
    { keys: [CLOUD_ORIGINS_KEY, FILE_SYNC_SOURCE_KEY] },
  );
  const restore = () =>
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
    );
  await inObsidian(
    async ({ app }, { originsKey, origins, marker, sourceKey, setupFile }) => {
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
  return restore;
}
