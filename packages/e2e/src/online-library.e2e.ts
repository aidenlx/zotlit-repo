import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { FileSystemAdapter, WorkspaceLeaf } from "obsidian";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { regex } from "@zotlit/config/regex";
import type { LibraryView } from "@zotlit/library-view/obsidian/library/view.ts";
import { RESOURCE_PACK_ID } from "@zotlit/plugin-services/core/managed-binary/resource-pack.ts";
import { ITEMS, NOTES } from "@zotlit/scripts/fixture";
import { pluginsOption } from "@zotlit/scripts/vault-plugins";
import {
  anyNumber,
  notStringMatching,
  objectContaining,
  stringMatching,
} from "@zotlit/shared/__fixtures__/matchers";
import { requestLibraryChange } from "@zotlit/web-library/fake-zotero-api/server";

import { prepareRunWindow } from "./background-throttling.ts";
import {
  annotationItem,
  annotationKeys,
  attachmentAnnotations,
  e2eFixture,
  reachable,
  runVaultScript,
  targetItem,
  workspaceRoot,
} from "./e2e-run-fixture.ts";
import { openProfilesSettings } from "./e2e-run-helpers.ts";
import {
  pressPromptKey,
  clickModalButton,
  observeNotices,
} from "./e2e-run-note-helpers.ts";
import type { ItemQueryReport } from "./e2e-run-query-types.ts";
import { revealQueryView, readQueryViewUntil } from "./note-query-view.ts";
import {
  clearNotices,
  cliCommand,
  obRun,
  obRunUntil,
  readUntil,
} from "./obsidian-cli.ts";
import type { LibrarySourceRows, OnlineLibraryApi } from "./online-library.ts";
import {
  changeStoredReplica,
  closeOtherWindow,
  DATED_ITEM,
  DOOMED_ITEM,
  enableZotlitRecordingSearchIndex,
  focusMainWindow,
  GROUP_ITEM,
  GROUPS_ONLY,
  installPackVariant,
  librarySourceRows,
  linkSecret,
  messagePattern,
  ONLINE_ITEM,
  onlineStatusShows,
  pickRowOption,
  probeWebWorker,
  READ_ALL,
  recordedReads,
  recordedSearchIndex,
  recordReads,
  replicaPoolFiles,
  replicaFileBytes,
  replicaPoolHolds,
  replicaPoolNames,
  readReplicaCopy,
  scheduleTicks,
  searchItems,
  SECOND_ACCOUNT,
  SECOND_ITEM,
  setWebApiUrl,
  shortenSyncInterval,
  startOnlineLibraryApi,
  REPLICA_ROOTS,
  replicaFolderFiles,
  setOnlineLibraryRoot,
  WEB_API_URL_KEY,
} from "./online-library.ts";
import type { SearchAnswer } from "./query-search.ts";
import {
  heldSearchUntil,
  holdSearch,
  indexesReady,
  indexesReadyOf,
  readyIndexes,
  positiveColorIndexes,
  searchRequest,
  searchRow,
  oneCommentSearch,
  searchSettled,
} from "./query-search.ts";
import {
  keepRunPack,
  pressSettingRowAction,
  restartZotlit,
  restoreRunPack,
} from "./resource-pack.ts";
import { registerRunVaultGuard } from "./run-vault-guard.ts";
import {
  clearVault,
  e2eVaultDir,
  installPlugins,
  installWithoutEnabling,
} from "./vault-script.ts";
import { reloadWindow } from "./window-reload.ts";
import { turnZotlitOff } from "./zotlit-restart.ts";

const m = await import("@zotlit/plugin-messages/messages.ts");

const MAIN_SECRET = "zotero-online-library";
const SECOND_SECRET = "zotero-second-account";
const WEB_WORKER_NAME = "zotlit-zotero-reads-web";
const REPLICA_FILE = "/zotero-replica.sqlite";
const BUILD_FILE = "/zotero-replica-b.sqlite";
const SERVED_POOLS = [REPLICA_FILE, BUILD_FILE].map((file) => [
  file,
  `${file}-journal`,
]);
const LOCAL_SEARCH_FILE = "zotero-search.sqlite";
const SHORT_SYNC_INTERVAL_MS = 2_000;
const QUERY_NOTE = "Online query.md";
const ADDED_KEY = "ADDEDZL2";
const commandTitle = `${targetItem.title}, synced by the command`;
const focusedTitle = `${targetItem.title}, synced on the schedule`;
const awayTitle = `${targetItem.title}, synced when focus returns`;
const ONLINE_COMMENT_WORD = "holds";
const EDITED_ONLINE_COMMENT = "A comment that Sync now overwrote online";
const EDITED_ONLINE_COMMENT_WORD = "overwrote";
const BLUE = "#2ea8e5";
const HOLDING_NOTE = NOTES.find(
  ({ key, libraryID }) => key === "NNNNBBBB" && libraryID === 1,
)!;
const HOLDING_NOTE_PAPER = ITEMS.find(
  ({ itemID }) => itemID === HOLDING_NOTE.parentItemID,
)!;
const CJK_ITEM = {
  key: "CHNSEG5A",
  title: "长江流域的城市化研究",
  part: "城市",
  citationKey: "wangChangjiangUrbanization2015",
} as const;

let edits = 0;
async function edit(
  api: OnlineLibraryApi["main"],
  key: string,
  change: Record<string, unknown>,
): Promise<void> {
  edits += 1;
  await requestLibraryChange(api.baseUrl, {
    library: api.user.ref,
    operation: "edit-item",
    key,
    fields: {
      ...change,
      dateModified: Temporal.Instant.from("2026-02-01T00:00:00Z")
        .add({ seconds: edits })
        .toString(),
    },
  });
}

const names = {
  group: m.settings_library_source_heading(),
  source: m.settings_library_source_name(),
  status: m.settings_online_status_name(),
};
const keyRow = m.settings_online_key_name();
const upToDate = messagePattern(m.settings_online_status_up_to_date, {
  time: "",
});
const exactly = (text: string) => regex(`^${RegExp.escape(text)}$`);
const startsWith = (text: string) => regex(`^${RegExp.escape(text)}`);
const [downloadedBefore, downloadedAfter] = m
  .settings_online_status_downloaded({ done: "@@" })
  .split("@@");
const downloadedPrefix = RegExp.escape(downloadedBefore!);
const downloadedSuffix = RegExp.escape(downloadedAfter!);
const downloadedWith = {
  zero: regex(`^${downloadedPrefix}0${downloadedSuffix}$`),
  some: regex(`^${downloadedPrefix}[1-9]\\d*${downloadedSuffix}$`),
  any: regex(`^${downloadedPrefix}\\d+${downloadedSuffix}$`),
  anyWithin: regex(`${downloadedPrefix}\\d+${downloadedSuffix}`),
};
const onlineRows = [
  names.source,
  keyRow,
  names.status,
  m.settings_online_language_name(),
  m.settings_online_remove_name(),
];

describe.skipIf(!reachable).each(REPLICA_ROOTS)(
  "Zotero online library on the $name",
  (root) => {
    const onWasm = root.key === "web";
    const vaultPath = e2eVaultDir(
      workspaceRoot,
      onWasm ? "online-library-vault" : `online-library-${root.slug}-vault`,
    );
    let vaultId = "";
    let api: OnlineLibraryApi;
    registerRunVaultGuard(() => vaultId, { leftovers: false });

    const stored = onWasm
      ? {
          files: () => replicaPoolFiles(vaultId),
          onlineFiles: () => replicaPoolFiles(vaultId),
          holds: (text: string) => replicaPoolHolds(vaultId, text),
          read: async <A>(read: (sqlite: DatabaseSync) => A) => {
            const replica = await replicaFileBytes(vaultId, REPLICA_FILE);
            if (!replica) throw new Error("Missing: the replica in OPFS");
            return readReplicaCopy(replica, null, read);
          },
        }
      : {
          files: async () =>
            (await replicaFolderFiles(vaultId))?.map(({ name }) => name) ??
            null,
          onlineFiles: async () => {
            const names = (await replicaFolderFiles(vaultId))
              ?.map(({ name }) => name)
              .filter((name) => !name.startsWith(LOCAL_SEARCH_FILE));
            return (names?.length ?? 0) > 0 ? names : null;
          },
          holds: async (text: string) =>
            ((await replicaFolderFiles(vaultId)) ?? []).some(({ bytes }) =>
              bytes.includes(text),
            ),
          read: async <A>(read: (sqlite: DatabaseSync) => A) => {
            const files = (await replicaFolderFiles(vaultId)) ?? [];
            const named = (suffix: string) =>
              files.find(
                ({ name }) => name === `zotero-replica.sqlite${suffix}`,
              )?.bytes ?? null;
            const replica = named("");
            if (!replica)
              throw new Error("Missing: the replica in the user-data folder");
            return readReplicaCopy(replica, named("-wal"), read);
          },
        };
    const openZoteroPage = () =>
      openProfilesSettings(vaultId, "settings_page_zotero");
    const rowsShow = (expected: readonly string[], what: string) =>
      librarySourceRows(vaultId, names, {
        ready: (shown: LibrarySourceRows) =>
          JSON.stringify(shown.rows) === JSON.stringify(expected),
        what,
      });
    const keyRowShownBy = async (action: string) => {
      await obRun(
        vaultId,
        ({ app, page }, { action }) => {
          app.setting.close();
          app.vault.setConfig("settingsPopoutWindow", true);
          page.press(
            app.workspace
              .getLeavesOfType("zotlit-library")[0]
              ?.view.containerEl.querySelector<HTMLElement>(action),
            action,
          );
        },
        { action },
      );
      await obRunUntil(
        vaultId,
        ({ app }, { row }) => {
          const win = app.setting.getPopoutWindow();
          const el = [
            ...(win?.document.querySelectorAll<HTMLElement>(".setting-item") ??
              []),
          ].find(
            (item) =>
              item.querySelector(".setting-item-name")?.textContent === row,
          );
          if (!win || !el) return null;
          const { top, bottom } = el.getBoundingClientRect();
          return {
            inView: top >= 0 && bottom <= win.innerHeight,
            focused: el.contains(win.document.activeElement),
          };
        },
        { row: keyRow },
        {
          ready: (shown) => shown?.inView === true && shown.focused,
          what: `${action} to show the key row, with the focus, in the settings window`,
        },
      );
      await obRun(vaultId, ({ app }) => {
        app.setting.close();
      });
    };
    const statusShows = (pattern: RegExp, what: string) =>
      onlineStatusShows(vaultId, { name: names.status, pattern, what });
    const syncNow = async () => {
      await clearNotices(vaultId);
      const pressed = await pressSettingRowAction(vaultId, {
        rowName: names.status,
        actionLabel: m.settings_online_sync_now(),
      });
      expect(pressed.buttons).toBe(1);
    };
    const searchUntil = (
      query: string,
      ready: (keys: string[]) => boolean,
      what: string,
    ) =>
      readUntil(
        async () => (await searchItems(vaultId, query)).map(({ key }) => key),
        ready,
        { what, tries: 120 },
      );
    const query = async (args: Record<string, string>) =>
      JSON.parse(
        await cliCommand(vaultId, "zotlit:query", { args }),
      ) as ItemQueryReport;
    const titleOf = async (key: string) =>
      ((await query({ filter: `indexedKey == "${key}"`, fields: "title" }))
        .rows?.[0]?.values.title as string | undefined) ?? null;
    const reloadWithButton = () =>
      reloadWindow(vaultId, (id) =>
        obRun(
          id,
          ({ app }, { row }) => {
            const button = [
              ...app.setting.containerEl.querySelectorAll<HTMLElement>(
                ".setting-item",
              ),
            ]
              .find(
                (el) =>
                  el.querySelector(".setting-item-name")?.textContent === row,
              )
              ?.querySelector<HTMLButtonElement>("button");
            if (!button) return false;
            setTimeout(() => button.click());
            return true;
          },
          { row: m.settings_library_source_reload_name() },
        ),
      );
    const removeOnlineData = async () => {
      await obRun(
        vaultId,
        ({ app, page }, { row }) => {
          page.press(
            [
              ...app.setting.containerEl.querySelectorAll<HTMLElement>(
                ".setting-item",
              ),
            ].find(
              (el) =>
                el.querySelector(".setting-item-name")?.textContent === row,
            ),
            row,
          );
        },
        { row: m.settings_online_remove_name() },
      );
      expect(
        await clickModalButton(
          vaultId,
          m.modal_online_remove_action(),
          "settings",
        ),
      ).toBe(true);
    };
    const secretCleared = () =>
      readUntil(
        () => secretState(SECOND_SECRET),
        (state) => state.kept && state.control === "",
        {
          what: "the key row to show the cleared secret at once, while the secret stays in the keychain",
        },
      );
    const secretState = (secret: string) =>
      obRun(
        vaultId,
        ({ app, page }, { secret, row }) => ({
          kept: app.secretStorage.getSecret(secret) !== null,
          control:
            page
              .settingRow(row)
              ?.querySelector(".setting-secret-value")
              ?.textContent?.trim() ?? null,
        }),
        { secret, row: keyRow },
      );
    const ensureOnlineSource = async () => {
      await setWebApiUrl(vaultId, api.url);
      await openZoteroPage();
      const reload = m.settings_library_source_reload_name();
      const shown = await librarySourceRows(vaultId, names, {
        ready: (rows) => rows.source !== null,
        what: "the Library source row",
      });
      if (shown.source === "web-api" && !shown.rows.includes(reload)) return;
      if (shown.source !== "web-api")
        await pickRowOption(vaultId, { name: names.source, value: "web-api" });
      await librarySourceRows(vaultId, names, {
        ready: (rows) => rows.rows.includes(reload),
        what: "the reload prompt for the online library",
      });
      await reloadWithButton();
      await openZoteroPage();
    };
    const accounts = {
      main: { secret: MAIN_SECRET, username: () => api.main.username },
      second: {
        secret: SECOND_SECRET,
        username: () => SECOND_ACCOUNT.username,
      },
    } as const;
    const ensureOnline = async (account: keyof typeof accounts) => {
      const { secret, username } = accounts[account];
      const value = api.keys[account];
      await ensureOnlineSource();
      const changed = await obRun(
        vaultId,
        ({ app }, { secret, value }) => {
          const stored = app.secretStorage.getSecret(secret);
          if (stored === null || stored === value) return false;
          app.secretStorage.setSecret(secret, value);
          return true;
        },
        { secret, value },
      );
      if ((await secretState(secret)).control !== secret)
        await linkSecret(vaultId, { row: keyRow, name: secret, value });
      else if (changed) await syncNow();
      const accepted = m.settings_online_key_accepted({ username: username() });
      const consent = startsWith(m.settings_online_problem_account_changed());
      const ready = (rows: LibrarySourceRows) =>
        rows.status !== null &&
        upToDate.test(rows.status) &&
        rows.accepted === accepted;
      const what = `the online library of the ${account} account to be up to date`;
      const shown = await librarySourceRows(vaultId, names, {
        ready: (rows) =>
          ready(rows) || (rows.status !== null && consent.test(rows.status)),
        what,
        tries: 240,
      });
      if (ready(shown)) return;
      await pressSettingRowAction(vaultId, {
        rowName: m.settings_online_replace_name(),
        actionLabel: m.settings_online_replace_action(),
      });
      await librarySourceRows(vaultId, names, { ready, what, tries: 240 });
    };
    const ensureTitle = async (title: string) => {
      await ensureOnline("main");
      if ((await titleOf(targetItem.key)) === title) return;
      await edit(api.main, targetItem.key, { title });
      await syncNow();
      await searchUntil(
        title,
        (keys) => keys.includes(targetItem.key),
        `Sync now to bring in the title "${title}"`,
      );
    };
    const openQueryNote = () =>
      obRun(
        vaultId,
        async ({ app }, { key, path }) => {
          app.setting.close();
          const block = (lines: string[]) =>
            ["```zotquery", ...lines, "```", ""].join("\n");
          const file =
            app.vault.getFileByPath(path) ??
            (await app.vault.create(
              path,
              [
                block([
                  "views:",
                  "  - type: table",
                  "    name: Online item",
                  "    from: items",
                  `    filters: indexedKey == "${key}"`,
                  "    order:",
                  "      - title",
                  "      - firstAuthor",
                  "      - date",
                  "    limit: 10",
                ]),
                block([
                  "views:",
                  "  - type: annotations",
                  "    name: Online annotations",
                  "    from: annotations",
                  `    filters: item.indexedKey == "${key}"`,
                  "    limit: 100",
                ]),
              ].join("\n"),
            ));
          const leaf = app.workspace.getLeaf("tab");
          await leaf.openFile(file, { state: { mode: "preview" } });
          app.workspace.setActiveLeaf(leaf, { focus: true });
        },
        { key: annotationItem.key, path: QUERY_NOTE },
      );

    beforeAll(async () => {
      await clearVault(runVaultScript, vaultPath);
      const plugins = await installPlugins(
        workspaceRoot,
        vaultPath,
        pluginsOption.default,
      );
      const pack = await installWithoutEnabling(
        workspaceRoot,
        vaultPath,
        RESOURCE_PACK_ID,
      );
      const created = await runVaultScript(["open", vaultPath, plugins, pack]);
      vaultId = created.stdout.trim().split("\n")[0]!.trim();
      await obRun(vaultId, ({ app }) => {
        app.vault.setConfig("nativeMenus", false);
      });
      await prepareRunWindow(vaultId);
      await setOnlineLibraryRoot(vaultId, root);
      api = await startOnlineLibraryApi(e2eFixture.databasePath);
      api.main.user.updateItem(annotationItem.key, {
        title: ONLINE_ITEM.title,
        citationKey: ONLINE_ITEM.citationKey,
        creators: [
          {
            creatorType: "author",
            firstName: "Ola",
            lastName: ONLINE_ITEM.lastName,
          },
        ],
      });
      api.main.user.updateItem(annotationKeys[0]!, {
        annotationComment: ONLINE_ITEM.comment,
      });
    }, 180_000);

    afterAll(async () => {
      if (vaultId) {
        await closeOtherWindow(vaultId).catch(() => undefined);
        await obRun(
          vaultId,
          async ({ app }, { urlKey }) => {
            app.setting.close();
            for (const key of Object.keys(localStorage))
              if (
                key.startsWith(`${app.appId}-zotlit-`) &&
                /library-source|online-library|zotero-web-api/.test(key)
              )
                localStorage.removeItem(key);
            app.saveLocalStorage(urlKey, null);
            for (const name of app.secretStorage.listSecrets())
              (
                app.secretStorage as typeof app.secretStorage & {
                  deleteSecret(id: string): void;
                }
              ).deleteSecret(name);
            await app.plugins.disablePlugin("zotlit");
            const remote =
              require("@electron/remote") as typeof import("@electron/remote");
            const { rmSync } = require("node:fs") as typeof import("node:fs");
            const { join } = require("node:path") as typeof import("node:path");
            rmSync(join(remote.app.getPath("userData"), "zotlit", app.appId), {
              recursive: true,
              force: true,
            });
            try {
              await (
                await (
                  await navigator.storage.getDirectory()
                ).getDirectoryHandle("zotlit")
              ).removeEntry(app.appId, { recursive: true });
            } catch {
              return;
            }
          },
          { urlKey: WEB_API_URL_KEY },
        ).catch(() => undefined);
      }
      await api?.[Symbol.asyncDispose]();
      await runVaultScript(["remove", vaultPath, "--purge"]);
    }, 120_000);

    it("selects the Zotero online library on this device, takes the key through the secret control, and shows the first build until it is up to date", async () => {
      await setWebApiUrl(vaultId, api.url);
      await openZoteroPage();
      expect(
        await librarySourceRows(vaultId, names, {
          ready: (shown) => shown.source === "file",
          what: "the Library source to show Zotero on this computer",
        }),
      ).toMatchObject({ rows: [names.source], source: "file" });

      await pickRowOption(vaultId, { name: names.source, value: "web-api" });
      await rowsShow(
        [
          names.source,
          m.settings_library_source_reload_name(),
          keyRow,
          m.settings_online_language_name(),
          m.settings_online_remove_name(),
        ],
        "the online library rows and the reload prompt",
      );

      await reloadWithButton();
      await openZoteroPage();
      await rowsShow(onlineRows, "the rows of the online library after reload");
      await statusShows(
        exactly(m.settings_online_status_no_key()),
        "the online library to ask for the secret with the key",
      );
      expect(await replicaPoolFiles(vaultId)).toBeNull();

      const asked = await obRunUntil(
        vaultId,
        ({ app }) => {
          app.setting.close();
          if (app.workspace.getLeavesOfType("zotlit-library").length === 0)
            app.commands.executeCommandById("zotlit:open-library-view");
          const list = app.workspace
            .getLeavesOfType("zotlit-library")[0]
            ?.view.containerEl.querySelector<HTMLElement>(
              '[data-library-not-found="list"]',
            );
          if (!list?.checkVisibility()) return null;
          return {
            text: list.textContent,
            buttons: [...list.querySelectorAll("button")].map(
              (button) => button.textContent,
            ),
          };
        },
        undefined,
        {
          ready: (shown) => shown !== null,
          what: "the Library View to ask for the Zotero API key",
        },
      );
      expect(asked?.text).toContain(m.library_view_online_no_key());
      expect(asked?.text).toContain(m.library_view_online_no_key_body());
      expect(asked?.buttons).toEqual([m.library_view_sync_add_key()]);
      for (const action of [
        '[data-library-not-found="list"] button',
        "[data-library-sync]",
      ])
        await keyRowShownBy(action);
      await openZoteroPage();
      await rowsShow(onlineRows, "the Zotero settings with the key row");

      const releaseCollections = api.main.hold(
        (request) => request.query.collectionKey !== undefined,
      );
      const releaseItems = api.main.hold(
        (request) => request.query.itemKey !== undefined,
      );
      try {
        await linkSecret(vaultId, {
          row: keyRow,
          name: MAIN_SECRET,
          value: api.keys.main,
        });
        await statusShows(
          downloadedWith.zero,
          "the first build to show the download of the library",
        );
        releaseCollections();
        await statusShows(
          downloadedWith.some,
          "the first build to count the collections and wait for the items",
        );
      } finally {
        releaseCollections();
        releaseItems();
      }
      await statusShows(upToDate, "the first build to end up to date");
      const accepted = m.settings_online_key_accepted({
        username: api.main.username,
      });
      expect(
        (
          await librarySourceRows(vaultId, names, {
            ready: (rows) => rows.accepted === accepted,
            what: "the status to name the account that Zotero accepted",
          })
        ).accepted,
      ).toBe(accepted);
      expect(
        await obRun(
          vaultId,
          async ({ app }, { secret }) => ({
            data: await app.vault.adapter.read(
              `${app.vault.configDir}/plugins/zotlit/data.json`,
            ),
            kept: app.secretStorage.getSecret(secret) !== null,
          }),
          { secret: MAIN_SECRET },
        ),
      ).toMatchObject({
        data: notStringMatching(
          regex(
            `${RegExp.escape(api.keys.main)}|${RegExp.escape(MAIN_SECRET)}`,
          ),
        ),
        kept: true,
      });
      expect(api.requests().every(({ key }) => key !== "invalid")).toBe(true);
    }, 240_000);

    it("reads the replica in search, a citation, a Query View and the Library View, with the values of the fake library", async () => {
      await ensureOnline("main");
      await searchUntil(
        ONLINE_ITEM.title,
        (keys) => keys.includes(annotationItem.key),
        "the item search to find the annotated item in the replica",
      );
      expect(await searchItems(vaultId, ONLINE_ITEM.title)).toContainEqual({
        key: annotationItem.key,
        title: ONLINE_ITEM.title,
      });

      const inserted = await obRun(
        vaultId,
        async ({ app, page }, { title, key }) => {
          app.setting.close();
          const file = await app.vault.create("Online citations.md", "");
          const leaf = app.workspace.getLeaf("tab");
          await leaf.openFile(file);
          app.workspace.setActiveLeaf(leaf, { focus: true });
          const { editor } = leaf.view as import("obsidian").MarkdownView;
          editor.focus();
          app.commands.executeCommandById("zotlit:insert-citation");
          const input = await page.until("the insert citation dialog", () =>
            activeDocument.querySelector<HTMLInputElement>(".prompt-input"),
          );
          input.value = title;
          input.dispatchEvent(new Event("input", { bubbles: true }));
          const row = await page.until(
            "the item in the insert citation dialog",
            () =>
              activeDocument.querySelector<HTMLElement>(
                `.prompt-results [data-indexed-key="${key}"]`,
              ),
            15_000,
          );
          const shown = row.textContent;
          row.dispatchEvent(new MouseEvent("click", { bubbles: true }));
          await page.until("the citation in the note", () =>
            editor.getValue().includes("@"),
          );
          return { shown, text: editor.getValue() };
        },
        { title: ONLINE_ITEM.title, key: annotationItem.key },
      );
      expect(inserted.shown).toContain(ONLINE_ITEM.title);
      expect(inserted.text).toContain(`@${ONLINE_ITEM.citationKey}`);
      const saved = await readUntil(
        () =>
          readFile(join(vaultPath, "Online citations.md"), "utf8").catch(
            () => null,
          ),
        (text) => text.includes(`@${ONLINE_ITEM.citationKey}`),
        { what: "the note on disk to hold the citation of the online item" },
      );
      expect(saved).not.toContain(annotationItem.citationKey);

      const fromQuery = await query({
        filter: `indexedKey == "${annotationItem.key}"`,
        fields: "title,creators,date,citationKey",
      });
      expect(fromQuery).toMatchObject({
        ok: true,
        identity: { source: { id: `web-api:${api.main.userID}` } },
        rows: [
          {
            indexedKey: annotationItem.key,
            values: objectContaining({
              title: ONLINE_ITEM.title,
              citationKey: ONLINE_ITEM.citationKey,
            }),
          },
        ],
      });

      const exportPath = join(
        e2eFixture.root,
        `online-export-${root.slug}.csv`,
      );
      await using exportCleanup = new AsyncDisposableStack();
      exportCleanup.defer(() => rm(exportPath, { force: true }));
      const receipt = JSON.parse(
        await cliCommand(vaultId, "zotlit:query", {
          args: {
            filter: `indexedKey == "${annotationItem.key}"`,
            fields: "title",
            format: "csv",
            output: exportPath,
          },
        }),
      ) as unknown;
      const exported = await readFile(exportPath);
      expect(receipt).toMatchObject({
        ok: true,
        identity: { source: { id: `web-api:${api.main.userID}` } },
        returnedCount: 1,
        file: { path: exportPath, bytes: exported.byteLength, format: "csv" },
      });
      expect(receipt).not.toHaveProperty("rows");
      expect(exported.toString("utf8")).toContain(
        `${annotationItem.key},${ONLINE_ITEM.title}`,
      );

      await openQueryNote();
      const table = await revealQueryView(vaultId, QUERY_NOTE, {
        block: 0,
      });
      const tableRow = await readQueryViewUntil(
        vaultId,
        async ({ page }, { view }) =>
          (await page.revealQueryView(view)).querySelector<HTMLElement>(
            '[data-query-table-row="item"]',
          )?.textContent ?? null,
        { view: table },
        {
          ready: (text) => text !== null,
          what: "the table row of the Query View",
        },
      );
      expect(tableRow).toContain(ONLINE_ITEM.title);
      expect(tableRow).toContain(ONLINE_ITEM.lastName);
      expect(tableRow).toContain(annotationItem.date);
      const cards = await revealQueryView(vaultId, QUERY_NOTE, {
        block: 1,
      });
      const shownCards = await readQueryViewUntil(
        vaultId,
        async ({ page }, { view }) =>
          [
            ...(await page.revealQueryView(view)).querySelectorAll<HTMLElement>(
              ".zt-annot-card",
            ),
          ]
            .map((card) => ({
              key: card.getAttribute("data-zotero-annotation-key")!,
              text: card.textContent,
            }))
            .sort((a, b) => a.key.localeCompare(b.key)),
        { view: cards },
        {
          ready: (shown) => shown.length > 0,
          what: "the annotation cards of the Query View",
        },
      );
      expect(shownCards.map(({ key }) => key)).toEqual(
        [...annotationKeys].sort(),
      );
      expect(
        shownCards.find(({ key }) => key === annotationKeys[0])?.text,
      ).toContain(ONLINE_ITEM.comment);

      expect(
        await obRunUntil(
          vaultId,
          async ({ app }, { key }) => {
            if (app.workspace.getLeavesOfType("zotlit-library").length === 0)
              app.commands.executeCommandById("zotlit:open-library-view");
            const row = app.workspace
              .getLeavesOfType("zotlit-library")[0]
              ?.view.containerEl.querySelector<HTMLElement>(
                `[data-query-papers-row="${key}"]`,
              );
            return row?.textContent ?? null;
          },
          { key: DATED_ITEM.key },
          {
            ready: (text) => text !== null,
            what: "the Library View to list the newest item of the replica",
            tries: 120,
          },
        ),
      ).toContain(DATED_ITEM.title);

      expect(await stored.files()).not.toEqual([]);
    }, 240_000);

    it("answers a held ZotLit Query search by a word of an annotation comment with its paper and the comment as its match, and answers again when Sync now brings a new comment", async () => {
      await ensureOnline("main");
      const paper = { key: annotationItem.key, title: ONLINE_ITEM.title };
      const commented = attachmentAnnotations[0]!;
      const hitOf = (comment: string, word: string) => ({
        key: commented.key,
        comment,
        pageLabel: commented.pageLabel,
        word,
      });
      const noteRow = {
        indexedKey: HOLDING_NOTE_PAPER.key,
        values: {
          title: HOLDING_NOTE_PAPER.title,
          matches: [
            objectContaining({
              kind: "note",
              key: HOLDING_NOTE.key,
              field: "note",
            }),
          ],
        },
      };
      const findsPaper = (answer: SearchAnswer | null) =>
        answer?.kind === "result" &&
        answer.rows.some(({ indexedKey }) => indexedKey === paper.key);
      const syncComment = async (comment: string) => {
        await edit(api.main, annotationKeys[0]!, {
          annotationComment: comment,
        });
        await openZoteroPage();
        await syncNow();
      };
      await using cleanup = new AsyncDisposableStack();
      cleanup.use(
        await holdSearch(
          vaultId,
          "old word",
          searchRequest(ONLINE_COMMENT_WORD),
        ),
      );
      cleanup.use(
        await holdSearch(
          vaultId,
          "new word",
          searchRequest(EDITED_ONLINE_COMMENT_WORD),
        ),
      );
      expect(ONLINE_ITEM.comment).toContain(ONLINE_COMMENT_WORD);
      expect(HOLDING_NOTE.note).toContain(ONLINE_COMMENT_WORD);
      expect(
        await heldSearchUntil(vaultId, {
          name: "old word",
          ready: indexesReady,
          what: "the held search of the comment word to answer from the ready indexes of the replica",
        }),
      ).toEqual({
        kind: "result",
        rows: [
          searchRow(paper, hitOf(ONLINE_ITEM.comment, ONLINE_COMMENT_WORD)),
          noteRow,
        ],
        search: oneCommentSearch(ONLINE_COMMENT_WORD, {
          found: {
            item: { count: 0, atLeast: false },
            annotation: { count: 1, atLeast: false },
            note: { count: 1, atLeast: false },
            abstract: { count: 0, atLeast: false },
          },
        }),
      });
      {
        await using conditions = new AsyncDisposableStack();
        const answerOf = async (
          search: string,
          indexes: readonly { readonly index: string }[] = readyIndexes,
        ) => {
          conditions.use(
            await holdSearch(vaultId, search, searchRequest(search)),
          );
          return await heldSearchUntil(vaultId, {
            name: search,
            ready: indexesReadyOf(indexes),
            what: `the held search "${search}" to answer from the ready indexes of the replica`,
          });
        };
        const rows = [
          searchRow(paper, hitOf(ONLINE_ITEM.comment, ONLINE_COMMENT_WORD)),
        ];
        expect(commented.color).toBe(BLUE);
        expect(
          await answerOf(
            `author:${ONLINE_ITEM.lastName} ${ONLINE_COMMENT_WORD}`,
          ),
        ).toEqual({
          kind: "result",
          rows,
          search: oneCommentSearch(ONLINE_COMMENT_WORD, {
            conditions: [
              [{ key: "author", value: ONLINE_ITEM.lastName, excluded: false }],
            ],
            filter: `creators.named("${ONLINE_ITEM.lastName}")`,
          }),
        });
        expect(
          await answerOf(
            `color:blue ${ONLINE_COMMENT_WORD}`,
            positiveColorIndexes,
          ),
        ).toEqual({
          kind: "result",
          rows,
          search: oneCommentSearch(ONLINE_COMMENT_WORD, {
            conditions: [[{ key: "color", value: "blue", excluded: false }]],
            filter: 'match.colorName == "blue"',
            indexes: positiveColorIndexes,
            found: { annotation: { count: 1, atLeast: false } },
          }),
        });
        expect(
          await answerOf(`author:Rougier ${ONLINE_COMMENT_WORD}`),
        ).toMatchObject({ kind: "result", rows: [] });

        const search = `author:${ONLINE_ITEM.lastName} ${ONLINE_COMMENT_WORD}`;
        const fields = ["comment", "matches", "matchCount"];
        const fromCli = await readUntil(
          () =>
            query({ from: "annotations", search, fields: fields.join(",") }),
          searchSettled,
          {
            what: `zotlit:query to answer the search ${search} from the ready indexes of the replica`,
            tries: 120,
          },
        );
        expect(fromCli).toMatchObject({
          ok: true,
          identity: { source: { id: `web-api:${api.main.userID}` } },
          request: { from: "annotations", search, fields },
          warnings: [],
          rows: [
            {
              indexedKey: commented.key,
              values: {
                comment: ONLINE_ITEM.comment,
                matches: searchRow(
                  paper,
                  hitOf(ONLINE_ITEM.comment, ONLINE_COMMENT_WORD),
                ).values.matches,
                matchCount: 1,
              },
            },
          ],
        });
        expect(fromCli.search).toEqual(
          oneCommentSearch(ONLINE_COMMENT_WORD, {
            conditions: [
              [{ key: "author", value: ONLINE_ITEM.lastName, excluded: false }],
            ],
            filter: `item.creators.named("${ONLINE_ITEM.lastName}")`,
            indexes: readyIndexes.filter(({ index }) => index === "units"),
            found: { annotation: { count: 1, atLeast: false } },
          }),
        );
      }
      expect(
        await heldSearchUntil(vaultId, {
          name: "new word",
          ready: indexesReady,
          what: "the held search of the new word to answer from the ready indexes of the replica",
        }),
      ).toMatchObject({ kind: "result", rows: [] });

      cleanup.defer(async () => {
        await syncComment(ONLINE_ITEM.comment);
        await heldSearchUntil(vaultId, {
          name: "old word",
          ready: findsPaper,
          what: "the held search of the comment word to find the paper after Sync now restores the comment",
        });
      });
      await syncComment(EDITED_ONLINE_COMMENT);
      expect(
        await heldSearchUntil(vaultId, {
          name: "new word",
          ready: (answer) =>
            answer?.kind === "result" && answer.rows.length > 0,
          what: "the held search of the new word to find the paper after Sync now",
        }),
      ).toEqual({
        kind: "result",
        rows: [
          searchRow(
            paper,
            hitOf(EDITED_ONLINE_COMMENT, EDITED_ONLINE_COMMENT_WORD),
          ),
        ],
        search: oneCommentSearch(EDITED_ONLINE_COMMENT_WORD),
      });
      expect(
        await heldSearchUntil(vaultId, {
          name: "old word",
          ready: (answer) => answer?.kind === "result" && !findsPaper(answer),
          what: "the held search of the old word to lose the paper after Sync now",
        }),
      ).toEqual(objectContaining({ kind: "result", rows: [noteRow] }));
    }, 240_000);

    it("keeps the md5, mtime and size of a PDF that Zotero storage holds, and answers them through the Worker", async () => {
      await ensureOnline("main");
      const pdfKey = "FILE2PDF";
      const file = {
        md5: "0f1e2d3c4b5a69788796a5b4c3d2e1f0",
        mtime: 1_765_400_000_000,
        size: 4_321_987,
      };
      api.main.user.putItem(
        {
          key: pdfKey,
          itemType: "attachment",
          parentItem: DATED_ITEM.key,
          linkMode: "imported_file",
          title: "Full Text PDF",
          contentType: "application/pdf",
          filename: "Datewright.pdf",
          md5: file.md5,
          mtime: file.mtime,
        },
        {},
        { file: { size: file.size } },
      );
      await openZoteroPage();
      await syncNow();
      const fileOf = (key: string) =>
        obRun(
          vaultId,
          async ({ zotlit }, { key }) => {
            const s = zotlit.services;
            return await s.bridge.runPromise(
              s.zoteroReads.reads.AttachmentFile({ attachmentKey: key }),
            );
          },
          { key },
        );
      expect(
        await readUntil(
          () => fileOf(pdfKey),
          (found) => found?.md5 === file.md5,
          {
            what: "the replica to keep the file of the PDF after Sync now",
            tries: 120,
          },
        ),
      ).toEqual(file);
      expect(await fileOf(DATED_ITEM.key)).toBeNull();

      const listed = (pdf: boolean) =>
        obRunUntil(
          vaultId,
          async ({ app, page }, { pdf }) => {
            app.setting.close();
            if (app.workspace.getLeavesOfType("zotlit-library").length === 0)
              app.commands.executeCommandById("zotlit:open-library-view");
            const leaf = (
              app.workspace.getLeavesOfType(
                "zotlit-library",
              ) as (WorkspaceLeaf & {
                view: LibraryView;
              })[]
            )[0];
            if (!leaf) return null;
            const el = leaf.view.contentEl;
            const pane = el.querySelector<HTMLElement>("[data-library-tree]");
            if (!pane) return null;
            if (getComputedStyle(pane).display === "none") {
              page.press(
                el.querySelector<HTMLElement>("[data-library-tree-toggle]"),
                "the Library Tree button",
              );
              return null;
            }
            const facet = pane.querySelector<HTMLElement>(
              '[data-library-facet="pdf"]',
            );
            if (!facet) return null;
            if ((facet.getAttribute("aria-pressed") === "true") !== pdf) {
              page.press(facet, "the PDF filter");
              return null;
            }
            await leaf.view.query.settled;
            const rows = [
              ...el.querySelectorAll<HTMLElement>("[data-query-papers-row]"),
            ];
            return {
              rows: rows.map((row) => row.dataset.queryPapersRow!).toSorted(),
              marked: rows
                .filter((row) =>
                  row.querySelector('[data-query-papers-attachment="pdf"]'),
                )
                .map((row) => row.dataset.queryPapersRow!)
                .toSorted(),
            };
          },
          { pdf },
          {
            ready: (shown) =>
              shown !== null &&
              shown.rows.length > 0 &&
              (!pdf || shown.rows.length === shown.marked.length),
            what: `the Library View with the PDF filter ${pdf ? "on" : "off"}`,
            tries: 120,
          },
        );
      const all = await listed(false);
      expect(all!.marked).toContain(DATED_ITEM.key);
      expect(all!.marked.length).toBeLessThan(all!.rows.length);
      expect((await listed(true))!.rows).toEqual(all!.marked);
      await listed(false);
    }, 240_000);

    it.runIf(!onWasm)(
      "keeps the replica in zotlit/<app id>/zotero-replica.sqlite under Obsidian's user-data folder, outside the vault, and lets no second connection open it",
      async () => {
        await ensureOnline("main");
        const where = await obRun(vaultId, ({ app }) => {
          const remote =
            require("@electron/remote") as typeof import("@electron/remote");
          const { existsSync } = require("node:fs") as typeof import("node:fs");
          const { join } = require("node:path") as typeof import("node:path");
          const { DatabaseSync } =
            require("node:sqlite") as typeof import("node:sqlite");
          const path = join(
            remote.app.getPath("userData"),
            "zotlit",
            app.appId,
            "zotero-replica.sqlite",
          );
          let second = "opened";
          try {
            const other = new DatabaseSync(path);
            try {
              other.prepare("select count(*) from items").get();
            } finally {
              other.close();
            }
          } catch (error) {
            second = Error.isError(error) ? error.message : String(error);
          }
          const vaultBase = (
            app.vault.adapter as FileSystemAdapter
          ).getBasePath();
          return {
            exists: existsSync(path),
            insideVault: path.startsWith(vaultBase),
            second,
          };
        });
        expect(where).toEqual({
          exists: true,
          insideVault: false,
          second: stringMatching(/database is locked/),
        });
        expect(await stored.files()).toContain("zotero-replica.sqlite");
      },
      120_000,
    );

    it.runIf(!onWasm)(
      "lists in Advanced only the online library data of vaults that Obsidian no longer knows, with its size and date, and removes one folder after its confirmation",
      async () => {
        await ensureOnline("main");
        const gone = "0e2e00000000dead";
        const planted = await obRun(
          vaultId,
          ({ app }, { gone }) => {
            const remote =
              require("@electron/remote") as typeof import("@electron/remote");
            const fs = require("node:fs") as typeof import("node:fs");
            const { join } = require("node:path") as typeof import("node:path");
            const userData = remote.app.getPath("userData");
            const registry = JSON.parse(
              fs.readFileSync(join(userData, "obsidian.json"), "utf-8"),
            ) as { vaults: Record<string, unknown> };
            return {
              folder: join(userData, "zotlit", gone),
              known: Object.keys(registry.vaults),
              mine: app.appId,
            };
          },
          { gone },
        );
        const folderExists = (path: string) =>
          obRun(
            vaultId,
            (_, { path }) =>
              (require("node:fs") as typeof import("node:fs")).existsSync(path),
            { path },
          );
        try {
          await obRun(
            vaultId,
            (_, { folder }) => {
              const fs = require("node:fs") as typeof import("node:fs");
              const { join } =
                require("node:path") as typeof import("node:path");
              fs.mkdirSync(folder, { recursive: true });
              fs.writeFileSync(
                join(folder, "zotero-replica.sqlite"),
                new Uint8Array(2_500_000),
              );
            },
            { folder: planted.folder },
          );
          expect(planted.known).toContain(planted.mine);
          await openProfilesSettings(vaultId, "settings_page_advanced");
          const shown = await readUntil(
            () =>
              obRun(vaultId, ({ app }) =>
                [
                  ...app.setting.containerEl.querySelectorAll<HTMLElement>(
                    ".setting-item",
                  ),
                ].map((el) => ({
                  name:
                    el.querySelector(".setting-item-name")?.textContent ?? "",
                  desc:
                    el.querySelector(".setting-item-description")
                      ?.textContent ?? "",
                })),
              ),
            (rows) => rows.some(({ name }) => name === gone),
            { what: "the folder of the removed vault in Advanced" },
          );
          expect(shown.find(({ name }) => name === gone)?.desc).toMatch(
            /^2\.5\sMB, /,
          );
          expect(
            shown.filter(({ name }) => planted.known.includes(name)),
          ).toEqual([]);

          await obRun(
            vaultId,
            ({ app, page }, { gone, label }) => {
              const row = [
                ...app.setting.containerEl.querySelectorAll<HTMLElement>(
                  ".setting-item",
                ),
              ].find(
                (el) =>
                  el.querySelector(".setting-item-name")?.textContent === gone,
              );
              page.press(
                row?.querySelector<HTMLElement>(
                  `[aria-label=${JSON.stringify(label)}]`,
                ),
                `the delete button of the row ${gone}`,
              );
            },
            { gone, label: "Delete" },
          );
          expect(
            await clickModalButton(
              vaultId,
              m.modal_online_remove_action(),
              "settings",
            ),
          ).toBe(true);
          await readUntil(
            () => folderExists(planted.folder),
            (exists) => !exists,
            { what: "the folder of the removed vault to leave the device" },
          );
          expect(await stored.files()).toContain("zotero-replica.sqlite");
        } finally {
          await obRun(
            vaultId,
            (_, { path }) => {
              (require("node:fs") as typeof import("node:fs")).rmSync(path, {
                recursive: true,
                force: true,
              });
            },
            { path: planted.folder },
          );
        }
      },
      120_000,
    );

    it.runIf(onWasm)(
      "runs the replica on opfs-sahpool in its Worker, with no OPFS warning in the Worker console",
      async () => {
        await ensureOnline("main");
        const probe = await probeWebWorker(vaultId, WEB_WORKER_NAME);
        expect(probe.found).toBe(true);
        expect(probe.vfs).toContain("opfs-sahpool");
        expect(probe.vfs).not.toContain("opfs");
        expect(probe.vfs).not.toContain("opfs-wl");
        expect(
          probe.console.filter((line) =>
            /Ignoring inability|OPFS asyncer/.test(line),
          ),
        ).toEqual([]);
        expect(SERVED_POOLS).toContainEqual(probe.pool?.files);
        const [served, journal] = probe.pool!.files;
        expect(probe.pool?.bytes[served!]).toBeGreaterThan(0);
        expect(probe.pool?.bytes[journal!]).toBe(0);
      },
      120_000,
    );

    it("brings an added, a changed and a deleted item in with Sync now and with the sync command", async () => {
      await ensureOnline("main");
      const changedTitle = `${targetItem.title}, revised online`;
      const doomed = DOOMED_ITEM;
      const doomedTitle = DOOMED_ITEM.title;
      expect(
        await searchUntil(
          doomedTitle,
          (keys) => keys.includes(doomed.key),
          "the item search to find the item that the fake library deletes next",
        ),
      ).toContain(doomed.key);
      expect(await titleOf(ADDED_KEY)).toBeNull();
      await requestLibraryChange(api.url, {
        library: api.main.user.ref,
        operation: "add-item",
        key: ADDED_KEY,
        fields: api.article({
          key: ADDED_KEY,
          title: "Added after the first build",
          date: "2026",
          lastName: "Newcomer",
          citationKey: "newcomerAdded2026",
        }),
      });
      await edit(api.main, targetItem.key, { title: changedTitle });
      await requestLibraryChange(api.url, {
        library: api.main.user.ref,
        operation: "delete-item",
        key: doomed.key,
      });

      await openZoteroPage();
      await syncNow();
      await searchUntil(
        "Added after the first build",
        (keys) => keys.includes(ADDED_KEY),
        "Sync now to bring in the added item",
      );
      await searchUntil(
        changedTitle,
        (keys) => keys.includes(targetItem.key),
        "Sync now to bring in the changed title",
      );
      await searchUntil(
        doomedTitle,
        (keys) => !keys.includes(doomed.key),
        "Sync now to remove the deleted item",
      );
      await statusShows(upToDate, "the status after Sync now");
      expect(await titleOf(doomed.key)).toBeNull();

      await edit(api.main, targetItem.key, { title: commandTitle });
      await clearNotices(vaultId);
      await obRun(vaultId, ({ app }) => {
        app.commands.executeCommandById("zotlit:sync-online-library");
      });
      await obRunUntil(
        vaultId,
        () =>
          [...document.querySelectorAll<HTMLElement>(".notice")].map(
            (notice) => notice.textContent,
          ),
        undefined,
        {
          ready: (texts) => texts.includes(m.notice_online_synced()),
          what: "the sync command to show its notice",
          tries: 120,
        },
      );
      await searchUntil(
        commandTitle,
        (keys) => keys.includes(targetItem.key),
        "the sync command to bring in the new title",
      );

      await openZoteroPage();
      await statusShows(upToDate, "the sync of the command to end");
      const stoppedTitle = `${targetItem.title}, synced after a stop`;
      await edit(api.main, targetItem.key, { title: stoppedTitle });
      const releaseItems = api.main.hold(
        (request) => request.query.itemKey !== undefined,
      );
      try {
        await openZoteroPage();
        await using recorded = await observeNotices(vaultId);
        await syncNow();
        await statusShows(
          downloadedWith.any,
          "Sync now to show the download that waits for the items",
        );
        await obRun(
          vaultId,
          async ({ page }) => {
            await page.observeFor(
              3_000,
              "the sync waits on the held items, and a notice of its progress opened 2 s into a sync before the progress moved to the settings row and the Library View",
            );
          },
          undefined,
        );
        const pressed = await pressSettingRowAction(vaultId, {
          rowName: names.status,
          actionLabel: m.settings_online_stop_sync(),
        });
        expect(pressed.buttons).toBe(1);
        await statusShows(
          startsWith(m.settings_online_problem_stopped()),
          "the status to name the sync that the user stopped",
        );
        expect(
          await recorded.read(),
          "a sync that runs for more than 2 seconds opens no notice",
        ).toEqual([]);
        releaseItems();
        await syncNow();
        await searchUntil(
          stoppedTitle,
          (keys) => keys.includes(targetItem.key),
          "the next sync to bring in the title after the stop",
        );
        expect(
          (await recorded.read()).filter(
            (text) =>
              text.includes(m.settings_failed_online_sync()) ||
              text.includes(m.notice_online_sync_failed()),
          ),
        ).toEqual([]);
      } finally {
        releaseItems();
      }
      await statusShows(
        upToDate,
        "the status after the sync that follows a stop",
      );
    }, 240_000);

    it("syncs on the schedule while Obsidian has focus and waits while it has none", async () => {
      await ensureTitle(commandTitle);
      const restarted = api.requests().length;
      const passes = () =>
        api
          .requests()
          .slice(restarted)
          .filter(({ path }) => path === `/users/${api.main.userID}/settings`)
          .length;
      await turnZotlitOff(vaultId);
      await shortenSyncInterval(vaultId, SHORT_SYNC_INTERVAL_MS);
      try {
        await focusMainWindow(vaultId, true);
        await searchUntil(
          commandTitle,
          (keys) => keys.includes(targetItem.key),
          "the restarted online library to read the replica",
        );
        await readUntil(
          async () => passes(),
          (count) => count >= 2,
          {
            what: "the start-up sync and one scheduled sync to pass",
          },
        );
        await edit(api.main, targetItem.key, { title: focusedTitle });
        await searchUntil(
          focusedTitle,
          (keys) => keys.includes(targetItem.key),
          "the schedule to bring in a change while Obsidian has focus",
        );

        await focusMainWindow(vaultId, false);
        const away = await scheduleTicks(vaultId);
        await obRunUntil(
          vaultId,
          async ({ page, zotlit }) => {
            const s = zotlit.services;
            const { syncing } = await s.bridge.runPromise(
              s.librarySource.syncStatus,
            );
            return { ticks: page.scratch.onlineLibraryTicks ?? 0, syncing };
          },
          undefined,
          {
            ready: ({ ticks, syncing }) => ticks > away && !syncing,
            what: "a pass of the schedule after the focus leaves, with no sync running",
            tries: 60,
          },
        );
        const before = api.requests().length;
        const passed = await scheduleTicks(vaultId);
        await edit(api.main, targetItem.key, { title: awayTitle });
        await readUntil(
          () => scheduleTicks(vaultId),
          (ticks) => ticks >= passed + 5,
          {
            what: "five passes of the schedule while Obsidian has no focus",
            tries: 120,
          },
        );
        expect(api.requests().length).toBe(before);
        expect(
          (await searchItems(vaultId, focusedTitle)).map(({ key }) => key),
        ).toContain(targetItem.key);

        await focusMainWindow(vaultId, true);
        await searchUntil(
          awayTitle,
          (keys) => keys.includes(targetItem.key),
          "the schedule to sync when Obsidian has focus again",
        );
      } finally {
        await shortenSyncInterval(vaultId, null);
        await closeOtherWindow(vaultId);
      }
    }, 240_000);

    it("refuses the actions that Zotero on this computer sends, and still follows a Library Link", async () => {
      await ensureOnline("main");
      await clearNotices(vaultId);
      await obRun(vaultId, ({ app, zotlit }) => {
        const s = zotlit.services;
        app.workspace.protocolHandler.handlers.get("zotlit/open")!({
          action: "zotlit/open",
          item: "1",
          "source-id": s.bridge.runSync(s.zoteroPref.current).sourceId!,
        });
      });
      await obRunUntil(
        vaultId,
        () =>
          [...document.querySelectorAll<HTMLElement>(".notice")].map(
            (notice) => notice.textContent,
          ),
        undefined,
        {
          ready: (texts) => texts.includes(m.notice_needs_local_zotero()),
          what: "the link from Zotero to be refused",
        },
      );

      await obRun(
        vaultId,
        ({ app }, { key }) => {
          app.workspace.protocolHandler.handlers.get("zotlit/show-in-library")!(
            {
              action: "zotlit/show-in-library",
              "item-key": key,
            },
          );
        },
        { key: annotationItem.key },
      );
      expect(
        await obRunUntil(
          vaultId,
          async ({ app }, { key }) => {
            const view = (
              app.workspace.getLeavesOfType(
                "zotlit-library",
              ) as (WorkspaceLeaf & {
                view: LibraryView;
              })[]
            )[0]?.view;
            if (!view?.query) return null;
            await view.query.settled;
            if (view.selected.key !== key) return null;
            return (
              view.containerEl.querySelector<HTMLElement>(
                `[data-query-papers-row="${key}"]`,
              )?.textContent ?? null
            );
          },
          { key: annotationItem.key },
          {
            ready: (text) => text !== null,
            what: "the Library Link to show the item in the Library View",
          },
        ),
      ).toContain(ONLINE_ITEM.title);
    }, 120_000);

    it("keeps the replica over a restart of Obsidian and reads it before any request", async () => {
      await ensureTitle(awayTitle);
      const files = await stored.files();
      const release = api.main.hold(() => true);
      const before = api.requests().length;
      try {
        await reloadWindow(vaultId);
        await searchUntil(
          awayTitle,
          (keys) => keys.includes(targetItem.key),
          "the restarted window to read the stored replica while no request is answered",
        );
      } finally {
        release();
      }
      await openZoteroPage();
      await statusShows(upToDate, "the status after the restart");
      const since = api.requests().slice(before);
      expect(
        since.filter(
          ({ query }) =>
            query.itemKey !== undefined || query.collectionKey !== undefined,
        ),
      ).toEqual([]);
      expect(
        since.find(({ path }) => path.endsWith("/settings")),
      ).toMatchObject({
        ifModifiedSinceVersion: anyNumber,
      });
      expect(await stored.files()).toEqual(files);
    }, 180_000);

    it("builds the search index of an older version again in the replica file, says Building until it is ready, and asks Zotero for no item", async () => {
      await ensureOnline("main");
      const searchIndexOf = (sqlite: DatabaseSync) => ({
        versions: sqlite
          .prepare("select key, value from itemIndexMeta order by key")
          .all(),
        queued: sqlite
          .prepare(
            "select name from sqlite_master where name = 'itemIndexPending'",
          )
          .all(),
        items: sqlite.prepare("select count(*) as n from itemIndexItems").get(),
        libraries: sqlite
          .prepare(
            "select libraryID, version from libraries order by libraryID",
          )
          .all(),
      });
      const built = await stored.read(searchIndexOf);
      const before = api.requests().length;
      await turnZotlitOff(vaultId);
      await changeStoredReplica(vaultId, root, {
        file: REPLICA_FILE,
        change: "update itemIndexMeta set value = 0 where key = 'index'",
      });
      await enableZotlitRecordingSearchIndex(vaultId);
      await searchUntil(
        ONLINE_ITEM.title,
        (keys) => keys.includes(annotationItem.key),
        "the search to find the online item after the build of its index",
      );
      await openZoteroPage();
      await statusShows(upToDate, "the status after the build of the index");
      const seen = await recordedSearchIndex(vaultId);
      console.log(
        `search index states after a start with an older index: ${JSON.stringify(seen)}`,
      );
      const [ready, ...building] = seen.toReversed();
      expect(ready).toEqual({ _tag: "Ready", updating: false });
      expect(building).not.toEqual([]);
      expect(building.filter(({ _tag }) => _tag !== "Building")).toEqual([]);
      expect(await stored.read(searchIndexOf)).toEqual(built);
      expect(
        api
          .requests()
          .slice(before)
          .filter(
            ({ query }) =>
              query.itemKey !== undefined || query.collectionKey !== undefined,
          ),
      ).toEqual([]);
    }, 180_000);

    it("builds the replica again in a new Zotero language and reads the date in it", async () => {
      const dateOf = async () =>
        (
          await query({
            filter: `indexedKey == "${DATED_ITEM.key}"`,
            fields: "date",
          })
        ).rows?.[0]?.values.date as { value: string; raw: string } | undefined;
      const rebuild = async ({
        language,
        old,
        value,
        from,
        to,
      }: {
        readonly language: string;
        readonly old: string;
        readonly value: string;
        readonly from: string;
        readonly to: string;
      }) => {
        const before = api.requests().length;
        const watched = onWasm
          ? await probeWebWorker(vaultId, WEB_WORKER_NAME, { watchPool: true })
          : null;
        expect(
          onWasm
            ? watched?.pool?.peak?.files
            : (await stored.files())?.map((name) => `/${name}`),
        ).toContain(from);
        await recordReads(vaultId);
        const itemVersions = (request: { path: string; query: object }) =>
          request.path === `/users/${api.main.userID}/items` &&
          (request.query as { format?: string }).format === "versions";
        const release = api.main.hold(itemVersions);
        try {
          await pickRowOption(vaultId, {
            name: m.settings_online_language_name(),
            value: language,
          });
          await readUntil(
            async () => api.requests().slice(before),
            (since) => since.some(itemVersions),
            {
              what: `the rebuild in ${language} to ask for the item versions`,
            },
          );
          expect(await dateOf()).toMatchObject({ value: old });
          expect(await searchItems(vaultId, ONLINE_ITEM.title)).toContainEqual({
            key: annotationItem.key,
            title: ONLINE_ITEM.title,
          });
        } finally {
          release();
        }
        await readUntil(
          () => dateOf().catch(() => null),
          (date) => date?.value === value,
          {
            what: `the rebuild in ${language} to commit the date`,
            tries: 240,
          },
        );
        await statusShows(upToDate, `the rebuild in ${language} to end`);
        const seen = await recordedReads(vaultId, { stop: true });
        expect(seen).toContain("changed");
        expect(seen).toContain("state:ready");
        expect(seen).not.toContain("state:loading");
        const names = onWasm
          ? await replicaPoolNames(vaultId)
          : (await stored.files())?.map((name) => `/${name}`);
        expect(names).toContain(to);
        expect(names).not.toContain(from);
        if (!onWasm) return;
        const { pool } = await probeWebWorker(vaultId, WEB_WORKER_NAME);
        if (!pool?.peak)
          throw new Error(
            "Missing: the pool peak of the online library Worker",
          );
        const { peak } = pool;
        console.log(
          `pool slots in use at the peak of the rebuild in ${language}: ${peak.size} of ${pool.capacity} ${JSON.stringify(peak.files)}`,
        );
        const named = (files: readonly string[]) =>
          files.filter((name) => name.startsWith("/")).toSorted();
        expect(named(peak.files)).toEqual(
          [from, `${from}-journal`, to, `${to}-journal`].toSorted(),
        );
        expect(named(pool.files)).toEqual([to, `${to}-journal`]);
        expect(pool.bytes[`${to}-journal`]).toBe(0);
        expect(peak.size).toBeLessThan(pool.capacity);
      };

      await ensureOnline("main");
      const withoutIndex = (files: string[] | null) =>
        files?.filter((name) => !name.endsWith("-shm"));
      const pool = withoutIndex(await stored.files());
      await rebuild({
        language: "en-GB",
        old: "2020-01-02",
        value: "2020-02-01",
        from: REPLICA_FILE,
        to: BUILD_FILE,
      });
      const british = await dateOf();
      await rebuild({
        language: "en-US",
        old: "2020-02-01",
        value: "2020-01-02",
        from: BUILD_FILE,
        to: REPLICA_FILE,
      });
      const american = await dateOf();
      expect({ british, american }).toMatchObject({
        british: { value: "2020-02-01", raw: `2020-02-01 ${DATED_ITEM.date}` },
        american: { value: "2020-01-02", raw: `2020-01-02 ${DATED_ITEM.date}` },
      });
      expect(withoutIndex(await stored.files())).toEqual(pool);
    }, 240_000);

    it("removes the personal library when the key reads only groups, keeps the group, and brings the personal library back with the grant", async () => {
      await ensureOnline("main");
      const found = async (title: string) =>
        (await searchItems(vaultId, title)).some((hit) => hit.title === title);
      const both = async () => ({
        personal: await found(DATED_ITEM.title),
        group: await found(GROUP_ITEM.title),
      });
      expect(await both()).toEqual({ personal: true, group: true });
      try {
        api.main.addKey(api.keys.main, GROUPS_ONLY);
        await syncNow();
        expect(
          await readUntil(both, (shown) => !shown.personal, {
            what: "Sync now to remove the personal library of a key that reads only groups",
            tries: 120,
          }),
        ).toEqual({ personal: false, group: true });
        await statusShows(
          upToDate,
          "the sync for the key that reads only groups to end",
        );
      } finally {
        api.main.addKey(api.keys.main, READ_ALL);
      }
      await syncNow();
      expect(
        await readUntil(both, (shown) => shown.personal, {
          what: "Sync now to bring the personal library back with the grant",
          tries: 120,
        }),
      ).toEqual({ personal: true, group: true });
      await statusShows(upToDate, "the status after the grant returns");
    }, 240_000);

    it("shows a group renamed online in the Library View after Sync now, with no reload", async () => {
      await ensureOnline("main");
      const renamed = "Reading circle renamed online";
      const tree = (ready: (text: string) => boolean, what: string) =>
        obRunUntil(
          vaultId,
          ({ app }) => {
            if (app.workspace.getLeavesOfType("zotlit-library").length === 0)
              app.commands.executeCommandById("zotlit:open-library-view");
            return (
              app.workspace
                .getLeavesOfType("zotlit-library")[0]
                ?.view.containerEl.querySelector<HTMLElement>(
                  "[data-library-tree]",
                )?.textContent ?? null
            );
          },
          undefined,
          { ready: (text) => text !== null && ready(text), what, tries: 120 },
        );
      const group = api.main.library({ type: "group", id: GROUP_ITEM.groupID });
      const before = group.group!;
      expect(
        await tree(
          (text) => text.includes(before.data.name),
          "the Library View to list the group",
        ),
      ).not.toContain(renamed);
      await obRun(vaultId, ({ app }) => {
        const { view } = app.workspace.getLeavesOfType("zotlit-library")[0]!;
        (view as typeof view & { e2eMark?: true }).e2eMark = true;
      });
      group.group = {
        ...before,
        version: before.version + 1,
        data: { ...before.data, name: renamed },
      };
      const syncLabel = () =>
        obRun(
          vaultId,
          ({ app }) =>
            app.workspace
              .getLeavesOfType("zotlit-library")[0]
              ?.view.containerEl.querySelector<HTMLElement>(
                "[data-library-sync]",
              )
              ?.getAttribute("aria-label") ?? null,
        );
      await clearNotices(vaultId);
      expect(
        await obRun(vaultId, async ({ app }) => {
          const action = app.workspace
            .getLeavesOfType("zotlit-library")[0]
            ?.view.containerEl.querySelector<HTMLElement>(
              "[data-library-sync]",
            );
          const cdp = (
            activeWindow as Window & {
              electronWindow: { webContents: import("electron").WebContents };
            }
          ).electronWindow.webContents.debugger;
          if (!cdp.isAttached()) cdp.attach("1.3");
          const media = (value: string) =>
            cdp.sendCommand("Emulation.setEmulatedMedia", {
              features: [{ name: "prefers-reduced-motion", value }],
            });
          await media("reduce");
          try {
            action?.click();
            const icon = action?.querySelector("svg");
            if (!action || !icon) return null;
            getComputedStyle(action).getPropertyValue("opacity");
            for (const animation of action.getAnimations()) animation.finish();
            return {
              reducedMotion: matchMedia("(prefers-reduced-motion: reduce)")
                .matches,
              running: action.hasAttribute("data-running"),
              opacity: getComputedStyle(action).opacity,
              spin: getComputedStyle(icon).animationName,
            };
          } finally {
            await media("");
            cdp.detach();
          }
        }),
      ).toEqual({
        reducedMotion: true,
        running: true,
        opacity: "0.4",
        spin: "none",
      });
      expect(
        await tree(
          (text) => text.includes(renamed),
          "the Library View to show the new group name",
        ),
      ).not.toContain(before.data.name);
      expect(
        await obRun(vaultId, ({ app }) => {
          const view = app.workspace.getLeavesOfType("zotlit-library")[0]?.view;
          return (view as { e2eMark?: true } | undefined)?.e2eMark ?? false;
        }),
      ).toBe(true);
      await readUntil(
        syncLabel,
        (shown) => {
          const [verb, status] = shown?.split("\n") ?? [];
          return (
            verb === m.library_view_sync_action() &&
            status !== undefined &&
            upToDate.test(status)
          );
        },
        { what: "the sync action to say that the library is up to date" },
      );
    }, 120_000);

    it("offers to replace the data for a key of another account, and replaces the replica with that account's library", async () => {
      await ensureOnline("main");
      await linkSecret(vaultId, {
        row: keyRow,
        name: SECOND_SECRET,
        value: api.keys.second,
      });
      await statusShows(
        startsWith(m.settings_online_problem_account_changed()),
        "the key of another account to wait for consent",
      );
      expect(await searchItems(vaultId, ONLINE_ITEM.title)).toContainEqual({
        key: annotationItem.key,
        title: ONLINE_ITEM.title,
      });
      await rowsShow(
        [
          names.source,
          keyRow,
          names.status,
          m.settings_online_replace_name(),
          m.settings_online_language_name(),
          m.settings_online_remove_name(),
        ],
        "the offer to use the new account",
      );
      await pressSettingRowAction(vaultId, {
        rowName: m.settings_online_replace_name(),
        actionLabel: m.settings_online_replace_action(),
      });
      await statusShows(upToDate, "the replica of the new account");
      await rowsShow(onlineRows, "the offer to go away");
      const accepted = m.settings_online_key_accepted({
        username: SECOND_ACCOUNT.username,
      });
      expect(
        (
          await librarySourceRows(vaultId, names, {
            ready: (rows) => rows.accepted === accepted,
            what: "the status to name the new account that Zotero accepted",
          })
        ).accepted,
      ).toBe(accepted);
      await searchUntil(
        SECOND_ITEM.title,
        (keys) => keys.includes(SECOND_ITEM.key),
        "the item search to read the library of the new account",
      );
      expect(
        (
          await query({
            filter: `indexedKey == "${SECOND_ITEM.key}"`,
            fields: "title",
          })
        ).identity?.source.id,
      ).toBe(`web-api:${SECOND_ACCOUNT.userID}`);
      expect(
        (await searchItems(vaultId, ONLINE_ITEM.title)).map(({ key }) => key),
      ).not.toContain(annotationItem.key);
      expect(
        await obRun<undefined, string | number | null>(vaultId, ({ app }) => {
          const account = app.loadLocalStorage("zotlit-online-library-account");
          return account === null || typeof account === "number"
            ? account
            : JSON.stringify(account);
        }),
      ).toBe(SECOND_ACCOUNT.userID);
    }, 240_000);

    it("names a refused key, a key without access and a rate wait, and keeps the last good data", async () => {
      await ensureOnline("second");
      const setSecret = (value: string) =>
        obRun(
          vaultId,
          ({ app }, { name, value }) => {
            app.secretStorage.setSecret(name, value);
          },
          { name: SECOND_SECRET, value },
        );
      const lastGood = (problem: string) =>
        messagePattern(
          (params: { time: string }) =>
            `${problem} ${m.settings_online_status_last_good(params)}`,
          { time: "" },
        );

      await setSecret(api.keys.unknown);
      await syncNow();
      await statusShows(
        lastGood(m.settings_online_problem_key_invalid()),
        "a refused key with the last good data",
      );
      expect(await titleOf(SECOND_ITEM.key)).toBe(SECOND_ITEM.title);

      await setSecret(api.keys.secondNoAccess);
      await syncNow();
      await statusShows(
        lastGood(m.settings_online_problem_no_access()),
        "a key with no read access",
      );

      await setSecret(api.keys.second);
      api.second.inject({
        match: ({ path, query }) =>
          path.endsWith("/items") && query.format === "versions",
        times: 2,
        answer: { status: 429, headers: { "Retry-After": "4" } },
      });
      await edit(api.second, SECOND_ITEM.key, {
        title: "Synced after the rate wait",
      });
      const before = api.second.requests.length;
      await syncNow();
      await statusShows(
        messagePattern(m.settings_online_status_rate_wait, { time: "" }),
        "the status to name the rate wait and when the sync continues",
      );
      await searchUntil(
        "Synced after the rate wait",
        (keys) => keys.includes(SECOND_ITEM.key),
        "the sync to go on after the rate wait",
      );
      await statusShows(upToDate, "the status after the rate wait");
      expect(
        api.second.requests
          .slice(before)
          .filter(({ status }) => status === 429),
      ).toHaveLength(2);
    }, 240_000);

    it.runIf(!onWasm)(
      "reads the online library with no Resource Pack, names the search component where the search results would be, and searches once the pack is back with no restart",
      async () => {
        await ensureTitle(awayTitle);
        await keepRunPack(vaultId, { file: true });
        try {
          await obRun(
            vaultId,
            ({ app }, { packId }) => {
              delete app.plugins.manifests[packId];
              app.plugins.didChange();
            },
            { packId: RESOURCE_PACK_ID },
          );
          await restartZotlit(vaultId, { asUpdated: false });
          await openZoteroPage();
          await statusShows(upToDate, "the status with no pack");
          expect(await titleOf(targetItem.key)).toBe(awayTitle);
          expect(await searchItems(vaultId, awayTitle)).toEqual([]);
          const empty = await obRun(
            vaultId,
            async ({ app, page }, { title }) => {
              app.setting.close();
              const file =
                app.vault.getFileByPath("Search with no pack.md") ??
                (await app.vault.create("Search with no pack.md", ""));
              const leaf = app.workspace.getLeaf("tab");
              await leaf.openFile(file);
              app.workspace.setActiveLeaf(leaf, { focus: true });
              (leaf.view as import("obsidian").MarkdownView).editor.focus();
              app.commands.executeCommandById("zotlit:insert-citation");
              const input = await page.until("the insert citation dialog", () =>
                activeDocument.querySelector<HTMLInputElement>(".prompt-input"),
              );
              input.value = title;
              input.dispatchEvent(new Event("input", { bubbles: true }));
              const row = await page.until(
                "the sentence where the results would be",
                () =>
                  activeDocument.querySelector<HTMLElement>(
                    ".prompt-results .suggestion-empty:has(button)",
                  ),
                15_000,
              );
              const shown = {
                text: row.textContent,
                button: row.querySelector("button")?.textContent ?? null,
              };
              return shown;
            },
            { title: awayTitle },
          );
          await pressPromptKey(vaultId, "Escape");
          expect(empty).toEqual({
            text: `${m.item_search_component_missing()}${m.settings_resource_pack_open()}`,
            button: m.settings_resource_pack_open(),
          });
        } finally {
          await obRun(
            vaultId,
            async ({ app }, { path }) => {
              for (const leaf of app.workspace.getLeavesOfType("markdown"))
                if (
                  (leaf.view as import("obsidian").MarkdownView).file?.path ===
                  path
                )
                  leaf.detach();
              const file = app.vault.getFileByPath(path);
              if (file) await app.vault.delete(file);
            },
            { path: "Search with no pack.md" },
          );
          await restoreRunPack(vaultId, m.notice_resource_pack());
        }
        await searchUntil(
          awayTitle,
          (keys) => keys.includes(targetItem.key),
          "the item search to start with the pack, with no restart of ZotLit",
        );
      },
      300_000,
    );

    it.runIf(!onWasm)(
      "shows the search component sentence after [@ with no Resource Pack, and cites a paper found by a part of its Chinese title once the pack is installed, with no restart",
      async () => {
        const note = "Cite by a part of a Chinese title.md";
        const typeCitation = async (text: string) => {
          await obRun(
            vaultId,
            async ({ app }, { path, text }) => {
              app.setting.close();
              const file =
                app.vault.getFileByPath(path) ??
                (await app.vault.create(path, ""));
              const leaf =
                app.workspace
                  .getLeavesOfType("markdown")
                  .find(
                    (leaf) =>
                      (leaf.view as import("obsidian").MarkdownView).file
                        ?.path === path,
                  ) ?? app.workspace.getLeaf("tab");
              await leaf.openFile(file);
              app.workspace.setActiveLeaf(leaf, { focus: true });
              const { editor } = leaf.view as import("obsidian").MarkdownView;
              editor.focus();
              editor.cm.dispatch({
                changes: {
                  from: 0,
                  to: editor.cm.state.doc.length,
                  insert: text,
                },
                selection: { anchor: text.length },
                userEvent: "input.type",
              });
            },
            { path: note, text },
          );
        };
        const rows = async (
          what: string,
          ready: (
            shown: { component: string | null; text: string }[],
          ) => boolean,
        ) =>
          await obRunUntil(
            vaultId,
            ({ app }, { query }) => {
              const suggest = app.workspace.editorSuggest.suggests.find(
                (candidate) =>
                  candidate.constructor.name === "CitationEditorSuggest",
              );
              if (
                !suggest?.isOpen ||
                suggest.context?.query !== query ||
                suggest.suggestEl.hasAttribute("aria-busy")
              )
                return [];
              return [
                ...suggest.suggestEl.querySelectorAll<HTMLElement>(
                  ".suggestion-item",
                ),
              ].map((el) => ({
                component: el.getAttribute("data-search-component"),
                text: el.textContent,
              }));
            },
            { query: CJK_ITEM.part },
            { ready, what },
          );
        const choose = async (text: string) =>
          await obRun(
            vaultId,
            ({ app }, { text }) => {
              const suggest = app.workspace.editorSuggest.suggests.find(
                (candidate) =>
                  candidate.constructor.name === "CitationEditorSuggest",
              )!;
              const row = [
                ...suggest.suggestEl.querySelectorAll<HTMLElement>(
                  ".suggestion-item",
                ),
              ].find((el) => el.textContent.includes(text))!;
              const native = window.open;
              const opened: string[] = [];
              window.open = (url) => {
                opened.push(String(url));
                return null;
              };
              try {
                row.dispatchEvent(
                  new MouseEvent("mousemove", { bubbles: true }),
                );
                row.dispatchEvent(new MouseEvent("click", { bubbles: true }));
              } finally {
                window.open = native;
              }
              return opened;
            },
            { text },
          );

        await ensureOnline("main");
        await searchUntil(
          CJK_ITEM.part,
          (keys) => keys.includes(CJK_ITEM.key),
          "the full-text search to find the paper by a part of its Chinese title",
        );
        const ledger = await obRun(vaultId, ({ app }) =>
          JSON.stringify(app.loadLocalStorage("zotlit-use-ledger") ?? null),
        );
        await keepRunPack(vaultId, { file: true });
        try {
          await obRun(
            vaultId,
            ({ app }, { packId }) => {
              delete app.plugins.manifests[packId];
              app.plugins.didChange();
            },
            { packId: RESOURCE_PACK_ID },
          );
          await restartZotlit(vaultId, { asUpdated: false });
          await openZoteroPage();
          await statusShows(upToDate, "the status with no pack");

          await typeCitation(`[@${CJK_ITEM.part}`);
          expect(
            await rows(
              "the citation suggester to show the search component sentence in place of results",
              (shown) => shown.length === 1,
            ),
          ).toEqual([
            {
              component: "pack-absent",
              text: `${m.item_search_component_missing()}${m.settings_resource_pack_open()}`,
            },
          ]);
          expect(await choose(m.settings_resource_pack_open())).toEqual([
            `obsidian://show-plugin?id=${RESOURCE_PACK_ID}`,
          ]);

          await obRun(
            vaultId,
            async ({ app, page }) => {
              const { dir } = page.scratch.zotlitE2EPackManifest!;
              await app.vault.adapter.writeBinary(
                `${dir!}/main.js`,
                page.scratch.zotlitE2EPackFile!,
              );
              await app.plugins.loadManifest(dir!);
              app.plugins.didChange();
            },
            undefined,
            { timeoutMs: 60_000 },
          );
          await searchUntil(
            CJK_ITEM.part,
            (keys) => keys.includes(CJK_ITEM.key),
            "the full-text search to start with the pack, with no restart of ZotLit",
          );
          await obRunUntil(
            vaultId,
            async ({ zotlit }, { citationKey }) => {
              const s = zotlit.services;
              await s.bridge.runPromise(s.citationLookup.whenResolved);
              const answer = await s.bridge.runPromise(
                s.citationLookup.read({ citekeys: [citationKey] }),
              );
              return answer.resolve(citationKey).kind;
            },
            { citationKey: CJK_ITEM.citationKey },
            {
              ready: (kind) => kind === "unique",
              what: "the citation key of the paper to resolve",
            },
          );
          await typeCitation(`[@${CJK_ITEM.part}`);
          await rows(
            "the citation suggester to find the paper by a part of its Chinese title",
            (shown) => shown.some(({ text }) => text.includes(CJK_ITEM.title)),
          );
          expect(await choose(CJK_ITEM.title)).toEqual([]);
          expect(
            await obRunUntil(
              vaultId,
              ({ app }) => app.workspace.activeEditor?.editor?.getValue() ?? "",
              undefined,
              {
                ready: (value) => value.includes(`@${CJK_ITEM.citationKey}`),
                what: "the citation of the paper in the note",
              },
            ),
          ).toContain(`@${CJK_ITEM.citationKey}`);
          await obRunUntil(
            vaultId,
            ({ app }) =>
              JSON.stringify(app.loadLocalStorage("zotlit-use-ledger") ?? null),
            undefined,
            {
              ready: (saved) => saved !== ledger,
              what: "the use of the cited paper in the use ledger",
            },
          );
        } finally {
          await obRun(
            vaultId,
            async ({ app }, { path }) => {
              app.workspace.editorSuggest.suggests
                .find(
                  (candidate) =>
                    candidate.constructor.name === "CitationEditorSuggest",
                )
                ?.close();
              for (const leaf of app.workspace.getLeavesOfType("markdown"))
                if (
                  (leaf.view as import("obsidian").MarkdownView).file?.path ===
                  path
                )
                  leaf.detach();
              const file = app.vault.getFileByPath(path);
              if (file) await app.vault.delete(file);
            },
            { path: note },
          );
          await restoreRunPack(vaultId, m.notice_resource_pack());
          await turnZotlitOff(vaultId);
          await obRun(
            vaultId,
            async ({ app }, { saved }) => {
              app.saveLocalStorage("zotlit-use-ledger", JSON.parse(saved));
              await app.plugins.enablePlugin("zotlit");
            },
            { saved: ledger },
            { timeoutMs: 120_000 },
          );
        }
        expect(
          await obRun(vaultId, ({ app }) =>
            JSON.stringify(app.loadLocalStorage("zotlit-use-ledger") ?? null),
          ),
        ).toBe(ledger);
      },
      300_000,
    );

    it.runIf(onWasm)(
      "names each state of the Resource Pack, and removes the online library data when no Worker runs",
      async () => {
        await ensureOnline("second");
        await keepRunPack(vaultId, { file: true });
        let restored = false;
        try {
          for (const [variant, text] of [
            ["older", m.settings_resource_pack_status_pack_outdated()],
            ["newer", m.settings_resource_pack_status_plugin_outdated()],
            ["damaged", m.settings_resource_pack_status_damaged()],
          ] as const) {
            await installPackVariant(vaultId, variant);
            await restartZotlit(vaultId, { asUpdated: false });
            await openZoteroPage();
            await statusShows(
              exactly(text),
              `the status with a ${variant} pack`,
            );
          }
          await obRun(
            vaultId,
            ({ app }, { packId }) => {
              delete app.plugins.manifests[packId];
              app.plugins.didChange();
            },
            { packId: RESOURCE_PACK_ID },
          );
          await restartZotlit(vaultId, { asUpdated: false });
          await openZoteroPage();
          await statusShows(
            exactly(m.settings_resource_pack_status_absent()),
            "the status with no pack",
          );
          expect(SERVED_POOLS).toContainEqual(await replicaPoolNames(vaultId));
          await openQueryNote();
          const failed = await readQueryViewUntil(
            vaultId,
            async ({ page }, { view }) =>
              (await page.revealQueryView(view)).querySelector<HTMLElement>(
                "[data-query-diagnostic]",
              )?.textContent ?? null,
            {
              view: await revealQueryView(vaultId, QUERY_NOTE, { block: 0 }),
            },
            {
              ready: (text) => text !== null,
              what: "the Query View to explain why it shows no result",
            },
          );
          expect(failed).toContain(m.query_view_failed());
          expect(failed).toContain(m.query_view_failure_library_unavailable());
          expect(failed).not.toMatch(/zotlit:|--\w/);
          await openZoteroPage();

          await removeOnlineData();
          await statusShows(
            exactly(m.settings_online_status_no_key()),
            "the no-key state after the removal with no Worker",
          );
          expect(await replicaPoolFiles(vaultId)).toBeNull();
          await secretCleared();
          expect(
            await obRun<undefined, string | number | null>(
              vaultId,
              ({ app }) => {
                const account = app.loadLocalStorage(
                  "zotlit-online-library-account",
                );
                return account === null || typeof account === "number"
                  ? account
                  : JSON.stringify(account);
              },
            ),
          ).toBeNull();

          await restoreRunPack(vaultId, m.notice_resource_pack());
          restored = true;
        } finally {
          if (!restored)
            await restoreRunPack(vaultId, m.notice_resource_pack());
        }
        await restartZotlit(vaultId, { asUpdated: false });
        await openZoteroPage();
        await statusShows(
          exactly(m.settings_online_status_no_key()),
          "the online library with no key after the pack returns",
        );
      },
      300_000,
    );

    it("removes the online library data while its Worker runs and keeps the secret: the folder of this vault keeps only the local search index, with no item, no synced library and no account of Zotero, and the next sync builds the library again", async () => {
      await ensureOnline("second");
      const restarted = api.requests().length;
      await turnZotlitOff(vaultId);
      await shortenSyncInterval(vaultId, SHORT_SYNC_INTERVAL_MS);
      try {
        await focusMainWindow(vaultId, true);
        await readUntil(
          async () =>
            api
              .requests()
              .slice(restarted)
              .filter(
                ({ path }) =>
                  path === `/users/${SECOND_ACCOUNT.userID}/settings`,
              ).length,
          (passes) => passes >= 2,
          {
            what: "the start-up sync and one pass of the shortened schedule before the removal",
          },
        );
        await openZoteroPage();
        await statusShows(upToDate, "the status before the removal");
        const held = await titleOf(SECOND_ITEM.key);
        expect(held).not.toBeNull();
        expect(await stored.holds(held!)).toBe(true);

        await removeOnlineData();
        await statusShows(
          exactly(m.settings_online_status_no_key()),
          "the no-key state after the removal",
        );
        const requests = api.requests().length;
        await secretCleared();
        expect(await stored.holds(held!)).toBe(false);
        await readUntil(
          async () => ({
            title: await titleOf(SECOND_ITEM.key).catch(() => null),
          }),
          (read) => read.title === null,
          { what: "the online library to read no item after the removal" },
        );
        const passed = await scheduleTicks(vaultId);
        await readUntil(
          () => scheduleTicks(vaultId),
          (ticks) => ticks >= passed + 5,
          {
            what: "five passes of the schedule after the removal",
            tries: 120,
          },
        );
        expect(api.requests().length).toBe(requests);
      } finally {
        await shortenSyncInterval(vaultId, null);
      }

      expect(await stored.onlineFiles()).toBeNull();

      await ensureOnline("second");
      expect(await titleOf(SECOND_ITEM.key)).not.toBeNull();
      expect(await stored.onlineFiles()).not.toBeNull();
    }, 240_000);

    it("reads the Zotero database file again after the source returns to Zotero on this computer", async () => {
      await ensureOnlineSource();
      await pickRowOption(vaultId, { name: names.source, value: "file" });
      await rowsShow(
        [names.source, m.settings_library_source_reload_name()],
        "the reload prompt for the file source",
      );
      await reloadWithButton();
      await openZoteroPage();
      await librarySourceRows(vaultId, names, {
        ready: (shown) => shown.rows.length === 1 && shown.source === "file",
        what: "the Library source group of the file source",
      });
      await searchUntil(
        targetItem.title,
        (keys) => keys.includes(targetItem.key),
        "the item search to read the Zotero database file",
      );
      expect(
        (
          await query({
            filter: `indexedKey == "${targetItem.key}"`,
            fields: "title",
          })
        ).identity?.source.id,
      ).not.toMatch(/^web-api:/);
    }, 180_000);
  },
);
