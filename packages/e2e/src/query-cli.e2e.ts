import { copyFile, mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { WorkspaceLeaf } from "obsidian";
import { describe, expect, it } from "vitest";

import type { LibraryView } from "@zotlit/library-view/obsidian/library/view.ts";
import {
  PACK_NOTICE_KEY,
  RESOURCE_PACK_ID,
} from "@zotlit/plugin-services/core/managed-binary/resource-pack.ts";
import { SEARCH_GUIDE_EXAMPLES } from "@zotlit/query-views/worker/item-query/search-guide.ts";
import {
  ANNOTATIONS,
  ATTACHMENTS,
  COLLECTIONS,
  ITEMS,
  LIBRARIES,
  discardFixture,
  getFixtureLayout,
} from "@zotlit/scripts/fixture";
import type { FixtureItem } from "@zotlit/scripts/fixture";
import {
  anyNumber,
  anyString,
  arrayContaining,
  stringContaining,
} from "@zotlit/shared/__fixtures__/matchers";

import { prepareRunWindow } from "./background-throttling.ts";
import { reachable } from "./e2e-run-fixture.ts";
import {
  BYTE_ORDER_MARK,
  annotationItem,
  attachmentAnnotations,
  booksProfile,
  e2eFixture,
  positionDocumentItem,
  targetItem,
  workspaceRoot,
} from "./e2e-run-fixture.ts";
import { openProfilesSettings } from "./e2e-run-helpers.ts";
import { registerEndToEndRunHooks, run } from "./e2e-run-lifecycle.ts";
import {
  addMyLibraryItems,
  SYNTHETIC_CORPUS_SIZE,
  SYNTHETIC_MARKER,
  clickModalButton,
  pressPromptKey,
  recordFrames,
  rendererHeap,
  startDatabaseRefresh,
  syntheticTitles,
} from "./e2e-run-note-helpers.ts";
import type {
  ItemQueryReport,
  ItemQuerySchemaReport,
  LibraryScopeReport,
} from "./e2e-run-query-types.ts";
import {
  expectQueryDiagnostic,
  itemsByModified,
} from "./e2e-run-query-types.ts";
import { wideWindow } from "./e2e-run-suite-helpers.ts";
import { obRun } from "./obsidian-cli.ts";
import { obRunUntil } from "./obsidian-cli.ts";
import { cli, cliCommand, readUntil, waitFor } from "./obsidian-cli.ts";
import { checkPerformanceBudgets } from "./performance-mode.ts";
import { searchSettled } from "./query-search.ts";
import {
  downloadedBinaries,
  keepRunPack,
  pressSettingRowAction,
  removeDownloadedBinaries,
  restartZotlit,
  restoreRunPack,
  seedDownloadedBinaries,
  settingRowShows,
} from "./resource-pack.ts";
import { clearVault, e2eVaultDir, vaultScript } from "./vault-script.ts";
import type { SavedTitle } from "./zotero-save-form.ts";
import { writeTitleAsZoteroSaves } from "./zotero-save-form.ts";

const CHINESE_TITLE_ITEM = ITEMS.find(({ key }) => key === "CHNSEG5A")!;

const quote = (text: string, separator: string) =>
  text.includes(separator) || /["\n]/.test(text)
    ? `"${text.replaceAll('"', '""')}"`
    : text;
const line = (cells: unknown[], separator: string) =>
  cells
    .map((value) =>
      quote(
        value == null
          ? ""
          : typeof value === "string"
            ? value
            : JSON.stringify(value),
        separator,
      ),
    )
    .join(separator);

interface SearchMatch {
  readonly kind: string;
  readonly key: string;
  readonly field: string;
  readonly pageLabel?: string;
  readonly snippet: string;
  readonly ranges: readonly (readonly [number, number])[];
}

const paperOf = (annotation: (typeof ANNOTATIONS)[number]) => {
  const attachment = ATTACHMENTS.find(
    ({ itemID }) => itemID === annotation.parentItemID,
  )!;
  return ITEMS.find(({ itemID }) => itemID === attachment.parentItemID)!;
};

const searchQuery = async (args: Readonly<Record<string, string>>) =>
  JSON.parse(
    await cliCommand(run.vaultId, "zotlit:query", { args }),
  ) as ItemQueryReport;

const settledSearchQuery = (args: Readonly<Record<string, string>>) =>
  readUntil(() => searchQuery(args), searchSettled, {
    what: `the indexes of the search ${args.search} to be built with every change`,
    tries: 120,
  });

describe.skipIf(!reachable)("End-to-end Run", () => {
  registerEndToEndRunHooks();

  it("projects aligned Relation Lists with [] through zotlit:query", async () => {
    const query = async (fields: string[]) =>
      JSON.parse(
        await cliCommand(run.vaultId, "zotlit:query", {
          args: { fields: fields.join(","), limit: "all" },
        }),
      ) as ItemQueryReport;
    const source = await query(["citationKey", "creators", "tags"]);
    const projected = await query([
      "citationKey",
      "creators[].fullName",
      "tags[].name",
    ]);
    expect(source.ok).toBe(true);
    expect(projected.ok).toBe(true);
    expect(projected.rows!.length).toBeGreaterThan(0);
    expect(projected.rows!.map((row) => row.indexedKey)).toEqual(
      source.rows!.map((row) => row.indexedKey),
    );
    expect(
      source.rows!.some((row) => (row.values.creators as unknown[]).length > 1),
    ).toBe(true);
    expect(
      source.rows!.some((row) => (row.values.tags as unknown[]).length > 0),
    ).toBe(true);
    for (const [index, row] of projected.rows!.entries()) {
      const values = source.rows![index]!.values;
      expect(row.values).toEqual({
        citationKey: values.citationKey,
        "creators[].fullName": (
          values.creators as { fullName: string | null }[]
        ).map((creator) => creator.fullName),
        "tags[].name": (values.tags as { name: string | null }[]).map(
          (tag) => tag.name,
        ),
      });
    }
  });

  it("projects library selectors through zotlit:query across the Fixture Libraries", async () => {
    const answer = JSON.parse(
      await cliCommand(run.vaultId, "zotlit:query", {
        args: { library: "all", fields: "citationKey,library" },
      }),
    ) as ItemQueryReport;
    expect(answer.ok).toBe(true);
    expect(answer.returnedCount).toBe(ITEMS.length);
    expect(answer.truncated).toBe(false);
    expect(new Set(answer.rows!.map((row) => row.values.library))).toEqual(
      new Set(
        LIBRARIES.map(({ groupID }) =>
          groupID === null ? "personal" : `group:${groupID}`,
        ),
      ),
    );
    for (const library of LIBRARIES) {
      for (const item of ITEMS.filter(
        (item) => item.libraryID === library.libraryID,
      )) {
        const indexedKey =
          library.groupID === null
            ? item.key
            : `${item.key}g${library.groupID}`;
        expect(
          answer.rows!.find((row) => row.indexedKey === indexedKey)?.values,
        ).toEqual({
          citationKey: item.citationKey,
          library:
            library.groupID === null ? "personal" : `group:${library.groupID}`,
        });
      }
    }
  });

  it("reads the Diagnostic Report of a failed zotlit:template-check", async () => {
    const answer = JSON.parse(
      await cliCommand(run.vaultId, "zotlit:template-check", {
        args: { mode: "sideways" },
      }),
    ) as {
      contractVersion: number;
      ok: boolean;
      diagnostic: {
        code: string;
        message: string;
        hint: string;
        report: string[];
      };
    };
    expect(answer.contractVersion).toBe(9);
    expect(answer.ok).toBe(false);
    expect(answer.diagnostic.code).toBe("INVALID_SELECTOR");
    expect(answer.diagnostic.report[0]).toBe(answer.diagnostic.message);
    expect(answer.diagnostic.report.at(-1)).toBe(answer.diagnostic.hint);
  });

  it("reads template data through zotlit:template-data without creating the attachment folder of Obsidian, and links an excerpt image saved there", async () => {
    const noteFolder = "Attachment folder probe";
    const notePath = `${noteFolder}/Probe.md`;
    const image = attachmentAnnotations.find(({ type }) => type === 3)!;
    const imageLink = async () => {
      const answer = JSON.parse(
        await cli([
          `vault=${run.vaultId}`,
          "zotlit:template-data",
          "root=note",
          `note=${notePath}`,
          "full",
        ]),
      ) as {
        ok: boolean;
        zt?: { annotations: { key: string; imgLink: unknown }[] };
      };
      expect(answer.ok, JSON.stringify(answer)).toBe(true);
      return JSON.stringify(
        answer.zt!.annotations.find(({ key }) => key === image.key)!.imgLink,
      );
    };
    await using cleanup = new AsyncDisposableStack();
    const saved = await obRun(
      run.vaultId,
      async ({ app, zotlit }, { noteFolder, notePath, itemKey }) => {
        const settings = zotlit.services.bridge.runSync(
          zotlit.services.settings.current,
        );
        zotlit.services.bridge.runSync(
          zotlit.services.settings.update({
            "attachment.import": true,
            "attachment.folder-path": null,
          }),
        );
        await app.vault.createFolder(noteFolder);
        await app.vault.create(notePath, `---\nzotero-key: ${itemKey}\n---\n`);
        return {
          attachmentFolderPath: app.vault.getConfig("attachmentFolderPath"),
          importEnabled: settings["attachment.import"],
          folderPath: settings["attachment.folder-path"],
        };
      },
      { noteFolder, notePath, itemKey: annotationItem.key },
    );
    cleanup.defer(() =>
      obRun(
        run.vaultId,
        async ({ app, zotlit }, { noteFolder, saved, imageKey }) => {
          app.vault.setConfig(
            "attachmentFolderPath",
            saved.attachmentFolderPath,
          );
          zotlit.services.bridge.runSync(
            zotlit.services.settings.update({
              "attachment.import": saved.importEnabled,
              "attachment.folder-path": saved.folderPath,
            }),
          );
          for (const path of [
            noteFolder,
            "zotlit-probe-attachments",
            `${imageKey}.png`,
          ]) {
            const held = app.vault.getAbstractFileByPath(path);
            if (held) await app.vault.delete(held, true);
          }
        },
        { noteFolder, saved, imageKey: image.key },
      ),
    );
    await obRunUntil(
      run.vaultId,
      async ({ zotlit }, { itemKey, notePath }) =>
        zotlit.services.bridge
          .runSync(zotlit.services.noteIndex.getNotesByItemKey(itemKey))
          .some((file) => file.path === notePath),
      { itemKey: annotationItem.key, notePath },
      { ready: (indexed) => indexed, what: "the probe note in the note index" },
    );

    const vaultPaths = () =>
      obRun(
        run.vaultId,
        async ({ app }) =>
          app.vault.getAllLoadedFiles().map(({ path }) => path),
        undefined,
      );
    const name = `${image.key}.png`;
    for (const [setting, path] of [
      ["zotlit-probe-attachments", `zotlit-probe-attachments/${name}`],
      [
        "./zotlit-probe-attachments",
        `${noteFolder}/zotlit-probe-attachments/${name}`,
      ],
      ["./", `${noteFolder}/${name}`],
      ["/", name],
    ] as const) {
      await obRun(
        run.vaultId,
        async ({ app }, { setting }) => {
          app.vault.setConfig("attachmentFolderPath", setting);
        },
        { setting },
      );
      const before = new Set(await vaultPaths());
      const unsaved = await imageLink();
      const added = (await vaultPaths()).filter((held) => !before.has(held));
      const saved = await obRun(
        run.vaultId,
        async ({ app }, { notePath, name }) => {
          const path = await app.fileManager.getAvailablePathForAttachment(
            name,
            notePath,
          );
          await app.vault.createBinary(path, new ArrayBuffer(8));
          return path;
        },
        { notePath, name },
      );
      expect({
        setting,
        added,
        saved,
        linkedBeforeSave: unsaved.includes(name),
        linkedAfterSave: (await imageLink()).includes(name),
      }).toEqual({
        setting,
        added: [],
        saved: path,
        linkedBeforeSave: false,
        linkedAfterSave: true,
      });
    }
  });

  it("answers zotlit:query over the Library Scope and over named Libraries with the Fixture's Indexed Keys", async () => {
    const [myLibrary, sharedReading] = LIBRARIES;
    const wireOf = (library: (typeof LIBRARIES)[number]) =>
      library.groupID === null
        ? { type: "personal" }
        : { type: "group", groupID: library.groupID, name: library.name };
    const selectorOf = (library: (typeof LIBRARIES)[number]) =>
      library.groupID === null ? "personal" : `group:${library.groupID}`;

    const scope = JSON.parse(
      await cliCommand(run.vaultId, "zotlit:library-scope"),
    ) as LibraryScopeReport;
    const inScope = (scope.available ?? []).map((entry) =>
      LIBRARIES.find((library) => library.libraryID === entry.libraryID)!,
    );
    expect(inScope.length).toBeGreaterThan(1);

    const limited = JSON.parse(
      await cliCommand(run.vaultId, "zotlit:query", {
        args: {
          fields: "[]",
          limit: "3",
        },
      }),
    ) as ItemQueryReport;

    expect(limited).toMatchObject({
      contractVersion: 4,
      command: "zotlit:query",
      ok: true,
      libraries: inScope.map(wireOf),
      request: {
        from: "items",
        library: inScope.map(selectorOf),
        fields: [],
        limit: 3,
      },
      returnedCount: 3,
      truncated: true,
    });
    expect(limited.rows!.map((row) => row.indexedKey)).toEqual(
      itemsByModified(inScope).slice(0, 3),
    );

    const range = JSON.parse(
      await cliCommand(run.vaultId, "zotlit:query", {
        args: {
          library: [selectorOf(sharedReading!), selectorOf(myLibrary!)].join(
            ",",
          ),
          fields: "[]",
          limit: "all",
        },
      }),
    ) as ItemQueryReport;

    expect(range).toMatchObject({
      ok: true,
      libraries: [wireOf(myLibrary!), wireOf(sharedReading!)],
      request: {
        library: [selectorOf(myLibrary!), selectorOf(sharedReading!)],
        limit: null,
      },
      truncated: false,
    });
    expect(range.rows!.map((row) => row.indexedKey)).toEqual(
      itemsByModified([myLibrary!, sharedReading!]),
    );

    const group = JSON.parse(
      await cliCommand(run.vaultId, "zotlit:query", {
        args: {
          library: selectorOf(sharedReading!),
          fields: "[]",
          limit: "all",
        },
      }),
    ) as ItemQueryReport;

    expect(group).toMatchObject({
      ok: true,
      libraries: [wireOf(sharedReading!)],
      request: { library: [selectorOf(sharedReading!)], limit: null },
      truncated: false,
    });
    expect(group.rows!.map((row) => row.indexedKey)).toEqual(
      itemsByModified([sharedReading!]),
    );

    const personalKeys = (
      predicate: (item: (typeof ITEMS)[number]) => boolean,
    ) => {
      const keys = new Set(
        ITEMS.filter(
          (item) => item.libraryID === myLibrary!.libraryID && predicate(item),
        ).map((item) => item.key),
      );
      return itemsByModified([myLibrary!]).filter((key) => keys.has(key));
    };
    const fullName = (creator: (typeof ITEMS)[number]["creators"][number]) =>
      creator.fieldMode === 1
        ? creator.lastName
        : `${creator.firstName} ${creator.lastName}`.trim();
    for (const [filter, predicate] of [
      [
        "/duplicate/i.matches(title)",
        (item: (typeof ITEMS)[number]) => /duplicate/i.test(item.title),
      ],
      [
        'creators.filter(index > 0).map(value.split(" ")[0]).contains("Michael")',
        (item: (typeof ITEMS)[number]) =>
          item.creators
            .slice(1)
            .some((creator) => fullName(creator).split(" ")[0] === "Michael"),
      ],
    ] as const) {
      const expected = personalKeys(predicate);
      expect(expected.length).toBeGreaterThan(1);
      const helpers = JSON.parse(
        await cliCommand(run.vaultId, "zotlit:query", {
          args: {
            library: selectorOf(myLibrary!),
            filter,
            fields: "[]",
            limit: "all",
          },
        }),
      ) as ItemQueryReport;
      expect(helpers).toMatchObject({
        ok: true,
        returnedCount: expected.length,
        truncated: false,
      });
      expect(helpers.rows!.map((row) => row.indexedKey)).toEqual(expected);
    }

    const exportPath = join(e2eFixture.root, "query-export.json");
    await using exportCleanup = new AsyncDisposableStack();
    exportCleanup.defer(() => rm(exportPath, { force: true }));
    const exportArgs = {
      library: selectorOf(sharedReading!),
      fields: "[]",
      limit: "all",
      output: exportPath,
    };
    const receipt: unknown = JSON.parse(
      await cliCommand(run.vaultId, "zotlit:query", { args: exportArgs }),
    );
    const exportedText = await readFile(exportPath, "utf8");
    expect(receipt).toMatchObject({
      ok: true,
      returnedCount: group.returnedCount,
      file: {
        path: exportPath,
        bytes: Buffer.byteLength(exportedText),
        format: "json",
      },
    });
    expect(receipt).not.toHaveProperty("rows");
    expect(JSON.parse(exportedText)).toEqual(group);
    const repeated: unknown = JSON.parse(
      await cliCommand(run.vaultId, "zotlit:query", { args: exportArgs }),
    );
    expect(repeated).toMatchObject({
      ok: false,
      diagnostic: { code: "output-error" },
    });
    expect(await readFile(exportPath, "utf8")).toBe(exportedText);

    const otherDir = join(e2eFixture.root, "query-other-source");
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(() => rm(otherDir, { recursive: true, force: true }));
    cleanup.defer(async () => {
      await obRun(
        run.vaultId,
        async ({ zotlit, page: pageHelpers }) => {
          const state = pageHelpers.scratch.__zotlitQuerySource;
          if (!state) return;
          const services = zotlit.services;
          services.bridge.runSync(
            services.zoteroPref.setDataDir(state.previous),
          );
          await state.lease?.[Symbol.asyncDispose]();
          delete pageHelpers.scratch.__zotlitQuerySource;
          await services.bridge.runPromise(services.zoteroReads.refresh);
        },
        undefined,
      );
    });
    await mkdir(otherDir, { recursive: true });
    const otherPath = join(otherDir, "zotero.sqlite");
    await copyFile(limited.identity!.source.databasePath, otherPath);
    {
      using sqlite = new DatabaseSync(otherPath);
      sqlite.exec(`
        insert into itemDataValues (value) values (9007199254740993);
        insert or replace into itemData (itemID, fieldID, valueID)
          select ${targetItem.itemID}, fieldID, last_insert_rowid()
          from fieldsCombined where fieldName = 'volume' and custom = 0;
      `);
    }
    await obRun(
      run.vaultId,
      async ({ zotlit, page: pageHelpers }, { otherDir }) => {
        const services = zotlit.services;
        const lease = await services.acquireZoteroRead();
        pageHelpers.scratch.__zotlitQuerySource = {
          lease,
          previous: services.bridge.runSync(services.zoteroPref.current)
            .dataDirOverride,
        };
        services.bridge.runSync(services.zoteroPref.setDataDir(otherDir));
        await services.bridge.runPromise(services.zoteroReads.refresh);
      },
      { otherDir },
    );
    const integerQuery = {
      library: "personal",
      filter: 'volume == "9007199254740993"',
      fields: "volume",
    };
    for (const filter of [
      integerQuery.filter,
      'volume.lower() == "9007199254740993"',
    ]) {
      const changed = JSON.parse(
        await cliCommand(run.vaultId, "zotlit:query", {
          args: { ...integerQuery, filter },
        }),
      ) as ItemQueryReport;
      expect(changed).toMatchObject({
        ok: true,
        identity: { source: { databasePath: otherPath } },
        rows: [
          {
            indexedKey: targetItem.key,
            values: { volume: "9007199254740993" },
          },
        ],
      });
    }
  });

  it("binds this to an Item and an Attachment through zotlit:query", async () => {
    const parents = ATTACHMENTS.filter(
      (attachment) => attachment.parentItemID === annotationItem.itemID,
    );
    const query = async (args: Record<string, string>) =>
      JSON.parse(
        await cliCommand(run.vaultId, "zotlit:query", {
          args: { fields: "[]", limit: "all", library: "personal", ...args },
        }),
      ) as ItemQueryReport;
    const keysOf = (report: ItemQueryReport) =>
      report.rows!.map((row) => row.indexedKey).toSorted();

    const marks = await query({
      from: "annotations",
      filter: "item == this.item",
      "this-item": annotationItem.key,
    });
    expect(marks).toMatchObject({
      ok: true,
      request: { context: { item: annotationItem.key } },
      warnings: [],
    });
    expect(keysOf(marks)).toEqual(
      ANNOTATIONS.filter((annotation) =>
        parents.some((parent) => parent.itemID === annotation.parentItemID),
      )
        .map((annotation) => annotation.key)
        .toSorted(),
    );

    const attachment = parents[0]!;
    const attachmentMarks = await query({
      from: "annotations",
      filter: "attachment == this.attachment",
      "this-attachment": attachment.key,
    });
    expect(keysOf(attachmentMarks)).toEqual(
      ANNOTATIONS.filter(
        (annotation) => annotation.parentItemID === attachment.itemID,
      )
        .map((annotation) => annotation.key)
        .toSorted(),
    );

    const files = await query({
      from: "attachments",
      filter: "item == this.item",
      "this-item": annotationItem.key,
    });
    expect(keysOf(files)).toEqual(
      parents.map((parent) => parent.key).toSorted(),
    );

    const item = await query({
      filter: "indexedKey == this.item.indexedKey",
      "this-item": annotationItem.key,
    });
    expect(keysOf(item)).toEqual([annotationItem.key]);

    const unbound = await query({
      from: "annotations",
      filter: "item == this.item",
    });
    expect(unbound).toMatchObject({
      ok: false,
      diagnostic: {
        code: "unbound-context",
        location: { argument: "filter", span: { from: 8, to: 17 } },
      },
    });
  });

  it("groups marks per paper through zotlit:query", async () => {
    const report = JSON.parse(
      await cliCommand(run.vaultId, "zotlit:query", {
        args: {
          from: "annotations",
          group: "item.citationKey",
          limit: "3",
          sort: "-dateModified",
          library: "personal",
          filter: `item.indexedKey == "${annotationItem.key}"`,
          fields: "dateModified,item.citationKey",
        },
      }),
    ) as ItemQueryReport;
    const parents = ATTACHMENTS.filter(
      (attachment) => attachment.parentItemID === annotationItem.itemID,
    );
    const marks = ANNOTATIONS.filter((annotation) =>
      parents.some((parent) => parent.itemID === annotation.parentItemID),
    );
    expect(marks.length).toBeGreaterThan(3);
    expect(report).toMatchObject({
      ok: true,
      request: { group: "item.citationKey" },
      totalCount: marks.length,
      returnedCount: 3,
      truncated: true,
      groups: [{ value: annotationItem.citationKey, count: marks.length }],
    });
    expect(report).not.toHaveProperty("rows");
    expect(report.groups![0]!.rows.map((row) => row.indexedKey)).toEqual(
      marks
        .toSorted((a, b) =>
          b.dateModified.localeCompare(a.dateModified) !== 0
            ? b.dateModified.localeCompare(a.dateModified)
            : a.sortIndex.localeCompare(b.sortIndex) !== 0
              ? a.sortIndex.localeCompare(b.sortIndex)
              : a.key.localeCompare(b.key),
        )
        .slice(0, 3)
        .map((mark) => mark.key),
    );
  });

  it("groups papers per year through zotlit:query", async () => {
    const report = JSON.parse(
      await cliCommand(run.vaultId, "zotlit:query", {
        args: {
          group: "date.year",
          limit: "1",
          library: "personal",
          fields: "title,date.year",
        },
      }),
    ) as ItemQueryReport;
    const papers = ITEMS.filter((item) => item.libraryID === 1);
    const years = [
      ...new Set(papers.map((item) => Number(item.date.slice(0, 4)))),
    ].sort((a, b) => a - b);
    expect(report).toMatchObject({
      ok: true,
      request: { group: "date.year" },
      totalCount: papers.length,
      returnedCount: years.length,
      truncated: true,
    });
    expect(report).not.toHaveProperty("rows");
    expect(
      report.groups!.map(({ value, count, rows }) => [
        value,
        count,
        rows.length,
      ]),
    ).toEqual(
      years.map((year) => [
        year,
        papers.filter((paper) => Number(paper.date.slice(0, 4)) === year)
          .length,
        1,
      ]),
    );
    for (const group of report.groups!)
      expect(group.rows[0]!.values["date.year"]).toBe(group.value);
    const split = JSON.parse(
      await cliCommand(run.vaultId, "zotlit:query", {
        args: { group: "library", library: "all", limit: "3" },
      }),
    ) as ItemQueryReport;
    expect(split).toMatchObject({ ok: true, totalCount: ITEMS.length });
    expect(split.groups).toHaveLength(LIBRARIES.length);
  });

  it("exports papers per year as CSV and every paper as TSV through zotlit:query", async () => {
    const args = {
      group: "date.year",
      limit: "1",
      library: "personal",
      fields: "title,date.year",
    };
    const report = JSON.parse(
      await cliCommand(run.vaultId, "zotlit:query", { args }),
    ) as ItemQueryReport;
    expect(report.groups!.length).toBeGreaterThan(1);
    const csvPath = join(e2eFixture.root, "query-per-year.csv");
    const tsvPath = join(e2eFixture.root, "query-papers.tsv");
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(() => rm(csvPath, { force: true }));
    cleanup.defer(() => rm(tsvPath, { force: true }));

    const receipt: unknown = JSON.parse(
      await cliCommand(run.vaultId, "zotlit:query", {
        args: { ...args, format: "csv", output: csvPath },
      }),
    );
    const csv = await readFile(csvPath);
    expect(receipt).toMatchObject({
      ok: true,
      returnedCount: report.returnedCount,
      file: { path: csvPath, bytes: csv.byteLength, format: "csv" },
    });
    expect(receipt).not.toHaveProperty("groups");
    expect(new TextDecoder("utf-8", { ignoreBOM: true }).decode(csv)).toBe(
      BYTE_ORDER_MARK +
        [
          "group,indexedKey,title,date.year",
          ...report.groups!.flatMap((group) =>
            group.rows.map((row) =>
              line(
                [
                  group.value,
                  row.indexedKey,
                  row.values.title,
                  row.values["date.year"],
                ],
                ",",
              ),
            ),
          ),
        ]
          .map((text) => `${text}\r\n`)
          .join(""),
    );

    const papers = JSON.parse(
      await cliCommand(run.vaultId, "zotlit:query", {
        args: { library: "personal", fields: "title", limit: "all" },
      }),
    ) as ItemQueryReport;
    await cliCommand(run.vaultId, "zotlit:query", {
      args: {
        library: "personal",
        fields: "title",
        limit: "all",
        format: "tsv",
        output: tsvPath,
      },
    });
    expect(await readFile(tsvPath, "utf8")).toBe(
      [
        "indexedKey\ttitle",
        ...papers.rows!.map((row) =>
          line([row.indexedKey, row.values.title], "\t"),
        ),
      ]
        .map((text) => `${text}\n`)
        .join(""),
    );

    expect(
      JSON.parse(
        await cliCommand(run.vaultId, "zotlit:query", {
          args: { ...args, format: "csv" },
        }),
      ),
    ).toMatchObject({
      ok: false,
      diagnostic: {
        code: "invalid-argument",
        details: { parameter: "format" },
      },
    });
  });

  it("searches annotations through zotlit:query search= with a word and an author, and answers the rows, the matched text and the search it read", async () => {
    const word = "probability";
    const author = "Ioannidis";
    const search = `author:${author} ${word}`;
    const fields = ["text", "matches", "matchCount"];
    const expected = ANNOTATIONS.filter(
      (annotation) =>
        paperOf(annotation).creators.some(
          ({ lastName }) => lastName === author,
        ) &&
        `${annotation.text ?? ""} ${annotation.comment ?? ""}`
          .toLowerCase()
          .includes(word),
    );
    expect(expected.length).toBeGreaterThan(1);

    const answer = await settledSearchQuery({
      from: "annotations",
      search,
      fields: fields.join(","),
    });

    expect(answer).toMatchObject({
      contractVersion: 4,
      command: "zotlit:query",
      ok: true,
      request: {
        from: "annotations",
        search,
        fields,
        sort: [{ field: "relevance", direction: "asc" }],
      },
      returnedCount: expected.length,
      truncated: false,
      warnings: [],
    });
    expect(answer.search).toEqual({
      terms: [[{ text: word, quoted: false, excluded: false }]],
      conditions: [[{ key: "author", value: author, excluded: false }]],
      filter: `item.creators.named("${author}")`,
      rest: word,
      hints: [],
      indexes: [
        {
          index: "units",
          state: { _tag: "Ready", updating: false },
          cut: false,
        },
      ],
      found: { annotation: { count: expected.length, atLeast: false } },
    });
    const keys = Object.keys(answer);
    expect(keys.indexOf("warnings")).toBeLessThan(keys.indexOf("search"));
    expect(keys.indexOf("search")).toBeLessThan(keys.indexOf("rows"));
    expect(answer.rows!.map(({ indexedKey }) => indexedKey).toSorted()).toEqual(
      expected.map(({ key }) => key).toSorted(),
    );
    for (const row of answer.rows!) {
      const annotation = expected.find(({ key }) => key === row.indexedKey)!;
      expect(row.values.text).toBe(annotation.text);
      expect(row.values.matchCount).toBe(1);
      const [match, ...more] = row.values.matches as SearchMatch[];
      expect(more).toEqual([]);
      expect(match).toMatchObject({
        kind: "annotation",
        key: annotation.key,
        field: "text",
        pageLabel: annotation.pageLabel,
      });
      const shown = match!.snippet.replaceAll(/^…|…$/gu, "");
      expect(annotation.text).toContain(shown);
      expect(match!.ranges).toHaveLength(
        shown.toLowerCase().split(word).length - 1,
      );
      for (const [from, to] of match!.ranges)
        expect(match!.snippet.slice(from, to).toLowerCase()).toBe(word);
    }
  });

  it("searches papers through zotlit:query search= with a phrase and an OR group, sorts them by relevance, and exports the matched text as lines of one CSV cell", async () => {
    const phrase = "scientific visualization";
    const either = ["definition", "defined"] as const;
    const search = `"${phrase}" (${either.join(" OR ")})`;
    const holds = (text: string | null | undefined) => {
      const folded = (text ?? "").toLowerCase();
      const words = folded.split(/[^\p{L}\p{N}]+/u);
      return (
        folded.includes(phrase) && either.some((word) => words.includes(word))
      );
    };
    const matched = ANNOTATIONS.filter((annotation) =>
      holds(`${annotation.text ?? ""} ${annotation.comment ?? ""}`),
    );
    const expected = Map.groupBy(
      matched,
      (annotation) => paperOf(annotation).key,
    );
    expect(ITEMS.filter(({ title }) => holds(title))).toEqual([]);
    expect([...expected.values()].some((units) => units.length > 1)).toBe(true);
    const args = { search, fields: "title,matches,matchCount" };

    const answer = await settledSearchQuery(args);

    expect(answer).toMatchObject({
      ok: true,
      request: {
        from: "items",
        search,
        fields: ["title", "matches", "matchCount"],
        sort: [{ field: "relevance", direction: "asc" }],
      },
      returnedCount: expected.size,
      warnings: [],
      search: {
        terms: [
          [{ text: phrase, quoted: true, excluded: false }],
          either.map((text) => ({ text, quoted: false, excluded: false })),
        ],
        conditions: [],
        filter: null,
        hints: [],
        indexes: [
          {
            index: "items",
            state: { _tag: "Ready", updating: false },
            cut: false,
          },
          {
            index: "units",
            state: { _tag: "Ready", updating: false },
            cut: false,
          },
        ],
      },
    });
    expect(answer.rows!.map(({ indexedKey }) => indexedKey).toSorted()).toEqual(
      [...expected.keys()].toSorted(),
    );
    for (const row of answer.rows!) {
      const units = expected.get(row.indexedKey)!;
      expect(row.values.matchCount).toBe(units.length);
      expect(
        (row.values.matches as SearchMatch[]).map(({ kind, key }) => ({
          kind,
          key,
        })),
      ).toEqual(
        expect.arrayContaining(
          units.map(({ key }) => ({ kind: "annotation", key })),
        ),
      );
    }

    const csvPath = join(e2eFixture.root, "query-search.csv");
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(() => rm(csvPath, { force: true }));
    const receipt = JSON.parse(
      await cliCommand(run.vaultId, "zotlit:query", {
        args: { ...args, format: "csv", output: csvPath },
      }),
    ) as ItemQueryReport;
    const csv = await readFile(csvPath);
    expect(receipt).toMatchObject({
      ok: true,
      returnedCount: answer.returnedCount,
      file: { path: csvPath, bytes: csv.byteLength, format: "csv" },
      warnings: [],
      search: answer.search,
    });
    expect(receipt).not.toHaveProperty("rows");
    const matchLines = (matches: readonly SearchMatch[]) =>
      matches
        .map(
          ({ kind, field, pageLabel, snippet }) =>
            `[${[kind, field, ...(pageLabel ? [`p. ${pageLabel}`] : [])].join(", ")}] ${snippet}`,
        )
        .join("\n");
    expect(new TextDecoder("utf-8", { ignoreBOM: true }).decode(csv)).toBe(
      BYTE_ORDER_MARK +
        [
          "indexedKey,title,matches,matchCount",
          ...answer.rows!.map((row) =>
            line(
              [
                row.indexedKey,
                row.values.title,
                matchLines(row.values.matches as SearchMatch[]),
                row.values.matchCount,
              ],
              ",",
            ),
          ),
        ]
          .map((text) => `${text}\r\n`)
          .join(""),
    );
  });

  it("removes a stray OR without losing an open quote or changing the matching books", async () => {
    const search = 'type:"book';
    const args = { fields: "[]", limit: "all" };
    const original = await searchQuery({ ...args, search: `OR ${search}` });
    expect(original.warnings).toMatchObject([
      { code: "search-hint", suggestions: [`search='${search}'`] },
    ]);
    expect(original.rows!.length).toBeGreaterThan(0);
    const corrected = await searchQuery({ ...args, search });
    expect(corrected.warnings).toEqual([]);
    expect(corrected.rows).toEqual(original.rows);
  });

  it("answers a zotlit:query search= that joins a word and a condition with OR with invalid-search at that part, and a tag that no Library has with unknown-search-value", async () => {
    const part = "figure OR tag:methodology";
    const joined = `year:2014 ${part}`;
    const from = joined.indexOf(part);
    const failed = await searchQuery({ search: joined, fields: "title" });
    expect(failed).toMatchObject({
      contractVersion: 4,
      command: "zotlit:query",
      ok: false,
      diagnostic: {
        code: "invalid-search",
        severity: "error",
        form: "word-or-condition",
        location: {
          argument: "search",
          span: { from, to: from + part.length },
        },
        excerpt: { before: "year:2014 ", at: part, after: "" },
      },
    });
    expect(failed).not.toHaveProperty("rows");
    const { message, hint, report } = failed.diagnostic!;
    expect(message).toContain(part);
    expect(report).toEqual([
      message,
      JSON.stringify(joined),
      " ".repeat(from + 2) + "^".repeat(part.length),
      hint,
    ]);

    const tag = "unshelved-zebra";
    expect(
      [...ITEMS, ...ANNOTATIONS].flatMap(({ tags }) =>
        (tags ?? []).filter(({ name }) => name === tag),
      ),
    ).toEqual([]);
    const unknown = await settledSearchQuery({
      from: "annotations",
      search: `figure tag:${tag}`,
      fields: "text",
    });
    expect(unknown).toMatchObject({
      ok: true,
      returnedCount: 0,
      rows: [],
      search: {
        conditions: [
          [{ key: "tag", value: tag, excluded: false, unknown: true }],
        ],
      },
    });
    expect(unknown.warnings).toEqual([
      {
        code: "unknown-search-value",
        severity: "warning",
        message: `No Target Library has the tag "${tag}", so tag:${tag} holds for no row.`,
        hint: "No correction. The host could not verify a change to search.",
        location: { argument: "search" },
        report: [
          `No Target Library has the tag "${tag}", so tag:${tag} holds for no row.`,
          "No correction. The host could not verify a change to search.",
        ],
        found: tag,
        expected: [],
        suggestions: [],
      },
    ]);
  });

  it("marks through zotlit:query search= an author that no Library has only when the answer has no row", async () => {
    const author = "Ioannidis";
    const missing = "Quillfeather";
    const creators = ITEMS.flatMap(({ creators }) => creators);
    expect(creators.some(({ lastName }) => lastName === author)).toBe(true);
    expect(
      creators.filter(({ firstName, lastName }) =>
        [firstName, lastName].includes(missing),
      ),
    ).toEqual([]);

    const unknown = await settledSearchQuery({
      search: `author:${missing} visualization`,
      fields: "title",
    });
    expect(unknown).toMatchObject({ ok: true, returnedCount: 0, rows: [] });
    expect(unknown.search!.conditions).toEqual([
      [{ key: "author", value: missing, excluded: false, unknown: true }],
    ]);
    const message = `No Target Library has a creator named "${missing}", so author:${missing} holds for no row.`;
    const hint = "No correction. The host could not verify a change to search.";
    expect(unknown.warnings).toEqual([
      {
        code: "unknown-search-value",
        severity: "warning",
        message,
        hint,
        location: { argument: "search" },
        report: [message, hint],
        found: missing,
        expected: [],
        suggestions: [],
      },
    ]);

    const noYear = await settledSearchQuery({
      search: `author:${author} year:1800`,
      fields: "title",
    });
    expect(noYear).toMatchObject({
      ok: true,
      returnedCount: 0,
      rows: [],
      warnings: [],
    });
    expect(noYear.search!.conditions.flat()).toEqual(
      expect.arrayContaining([
        { key: "author", value: author, excluded: false },
      ]),
    );
    expect(
      noYear
        .search!.conditions.flat()
        .filter((condition) => "unknown" in condition),
    ).toEqual([]);

    const either = await settledSearchQuery({
      search: `author:${author} OR author:${missing}`,
      fields: "title",
    });
    expect(either).toMatchObject({ ok: true, warnings: [] });
    expect(either.rows!.length).toBeGreaterThan(0);
    expect(either.search!.conditions).toEqual([
      [
        { key: "author", value: author, excluded: false },
        { key: "author", value: missing, excluded: false },
      ],
    ]);
  });

  it("computes Formulas on a Fixture Item through ZotLit Query", async () => {
    const query = async (args: Record<string, string>) =>
      JSON.parse(
        await cliCommand(run.vaultId, "zotlit:query", {
          args: { library: "personal", ...args },
        }),
      ) as ItemQueryReport;

    const computed = await query({
      filter: `indexedKey == "${annotationItem.key}"`,
      formulas: JSON.stringify({
        next: "date.year + 1",
        lower: "title.lower()",
        unused: "title",
      }),
      fields: "title,formula.next,formula.lower",
    });
    expect(computed).toMatchObject({
      ok: true,
      request: {
        formulas: {
          next: "date.year + 1",
          lower: "title.lower()",
          unused: "title",
        },
        fields: ["title", "formula.next", "formula.lower"],
      },
      warnings: [
        {
          code: "unused-formula",
          severity: "warning",
          location: { argument: "formulas", path: "unused" },
        },
      ],
      rows: [
        {
          indexedKey: annotationItem.key,
          values: {
            title: annotationItem.title,
            "formula.next": Number(annotationItem.date.slice(0, 4)) + 1,
            "formula.lower": annotationItem.title.toLowerCase(),
          },
        },
      ],
    });

    const failed = await query({
      filter: `indexedKey == "${annotationItem.key}"`,
      formulas: JSON.stringify({ volumes: "number(title)" }),
      fields: "formula.volumes",
    });
    expect(failed).toMatchObject({
      ok: true,
      rows: [
        {
          indexedKey: annotationItem.key,
          values: {
            "formula.volumes": {
              kind: "error",
              code: "unparseable-text",
              message: `number() cannot read ${JSON.stringify(annotationItem.title)} as a number.`,
            },
          },
        },
      ],
    });
    const excluded = await query({
      filter: `indexedKey == "${annotationItem.key}" && number(title) > 0`,
    });
    expect(excluded).toMatchObject({ ok: true, rows: [] });

    const arithmetic = await query({
      formulas: JSON.stringify({ twice: "title * 2" }),
      fields: "formula.twice",
    });
    expect(arithmetic).toMatchObject({
      ok: false,
      diagnostic: {
        code: "wrong-operand-type",
        location: { argument: "formulas", path: "twice" },
      },
    });

    const wrong = await query({
      formulas: JSON.stringify({ short: "title.nope()" }),
      fields: "formula.short",
    });
    expect(wrong).toMatchObject({
      ok: false,
      diagnostic: {
        code: "unknown-function",
        location: { argument: "formulas", path: "short" },
      },
    });
    expect(wrong.diagnostic!.report.join("\n")).toContain("formula.short");

    const undefinedFormula = await query({ fields: "formula.year" });
    expect(undefinedFormula).toMatchObject({
      ok: false,
      diagnostic: {
        code: "unknown-formula",
        expected: [],
        suggestions: [],
        hint: stringContaining("No correction"),
        location: { argument: "fields", index: 0 },
      },
    });
  });

  it("filters by a Formula and reads a dependent Formula through ZotLit Query", async () => {
    const query = async (args: Record<string, string>) =>
      JSON.parse(
        await cliCommand(run.vaultId, "zotlit:query", {
          args: { library: "personal", ...args },
        }),
      ) as ItemQueryReport;
    const yearOf = (item: FixtureItem) => Number(item.date.slice(0, 4));
    const recent = ITEMS.filter(
      (item) => item.libraryID === 1 && yearOf(item) >= 2020,
    );
    expect(recent.length).toBeGreaterThan(1);

    const report = await query({
      formulas: JSON.stringify({
        year: "date.year",
        next: "formula.year + 1",
      }),
      filter: "formula.year >= 2020",
      fields: "formula.next",
      limit: "100",
    });
    expect(report).toMatchObject({ ok: true, warnings: [] });
    expect(report.rows).toHaveLength(recent.length);
    expect(report.rows).toEqual(
      expect.arrayContaining(
        recent.map((item) => ({
          indexedKey: item.key,
          values: { "formula.next": yearOf(item) + 1 },
        })),
      ),
    );

    const cycle = await query({
      formulas: JSON.stringify({ a: "formula.b + 1", b: "formula.a" }),
      fields: "formula.a",
    });
    expect(cycle).toMatchObject({
      ok: false,
      diagnostic: {
        code: "formula-cycle",
        location: { argument: "formulas", path: "b" },
      },
    });
    expect(cycle.diagnostic!.report.join("\n")).toContain(
      "formula.a → formula.b → formula.a",
    );
  });

  it("groups papers per tag and per Collection through zotlit:query", async () => {
    const papers = ITEMS.filter((item) => item.libraryID === 1);
    const expectedGroups = (values: (paper: FixtureItem) => string[]) => {
      const groups = new Map<string | null, string[]>();
      for (const paper of papers) {
        const distinct = [...new Set(values(paper))];
        for (const value of distinct.length > 0 ? distinct : [null])
          groups.set(value, [...(groups.get(value) ?? []), paper.key]);
      }
      return groups;
    };
    const groupsOf = (report: ItemQueryReport) =>
      new Map(
        report.groups!.map(({ value, rows, count }) => [
          value,
          { count, keys: rows.map((row) => row.indexedKey).toSorted() },
        ]),
      );
    const query = async (args: Record<string, string>) =>
      JSON.parse(
        await cliCommand(run.vaultId, "zotlit:query", {
          args: { library: "personal", limit: "all", fields: "[]", ...args },
        }),
      ) as ItemQueryReport;

    const byTag = await query({ group: "tags[].name" });
    const tags = expectedGroups((paper) =>
      (paper.tags ?? []).map((tag) => tag.name),
    );
    expect(tags.size).toBeGreaterThan(2);
    expect(byTag).toMatchObject({
      ok: true,
      request: { group: "tags[].name" },
      totalCount: papers.length,
      truncated: false,
    });
    expect(groupsOf(byTag)).toEqual(
      new Map(
        [...tags].map(([value, keys]) => [
          value,
          { count: keys.length, keys: keys.toSorted() },
        ]),
      ),
    );
    expect(byTag.groups!.at(-1)!.value).toBeNull();
    expect(byTag.returnedCount).toBe(
      [...tags.values()].reduce((sum, keys) => sum + keys.length, 0),
    );
    expect(byTag.returnedCount).toBeGreaterThan(papers.length);

    const pathOf = (collectionID: number): string => {
      const collection = COLLECTIONS.find(
        (entry) => entry.collectionID === collectionID,
      )!;
      return collection.parentCollectionID === undefined
        ? collection.name
        : `${pathOf(collection.parentCollectionID)}/${collection.name}`;
    };
    const parent = COLLECTIONS.find(({ key }) => key === "PERSNAL2")!;
    const byCollection = await query({
      group: "collections[]",
      filter: `collections.within(${JSON.stringify(parent.name)})`,
    });
    const filed = papers.filter((paper) =>
      paper.collectionIDs.some((id) => pathOf(id).startsWith(parent.name)),
    );
    const collections = expectedGroups((paper) =>
      filed.includes(paper) ? paper.collectionIDs.map(pathOf) : [],
    );
    collections.delete(null);
    expect(byCollection).toMatchObject({
      ok: true,
      request: { group: "collections[]" },
      totalCount: filed.length,
    });
    expect(groupsOf(byCollection)).toEqual(
      new Map(
        [...collections].map(([value, keys]) => [
          value,
          { count: keys.length, keys: keys.toSorted() },
        ]),
      ),
    );
    expect(collections.has(`${parent.name}/Personal child`)).toBe(true);
  });

  it("queries an Item's reading record through zotlit:query from=annotations", async () => {
    const queryFixture = getFixtureLayout(
      join(workspaceRoot, ".scratch", "e2e-annotation-query-fixture"),
    );
    const queryVaultPath = e2eVaultDir(workspaceRoot, "annotation-query-vault");
    const queryVaultScript = vaultScript(workspaceRoot, queryFixture.root);
    await clearVault(queryVaultScript, queryVaultPath);
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await queryVaultScript(["remove", queryVaultPath, "--purge"]);
      await discardFixture(queryFixture);
    });
    const created = await queryVaultScript(["create", queryVaultPath]);
    const queryVaultId = created.stdout.trim().split("\n")[0]!.trim();
    await prepareRunWindow(queryVaultId);
    const report = JSON.parse(
      await cliCommand(queryVaultId, "zotlit:query", {
        args: {
          from: "annotations",
          filter: `item.indexedKey == "${annotationItem.key}"`,
          limit: "all",
        },
      }),
    ) as ItemQueryReport;
    expect(report).toMatchObject({
      contractVersion: 4,
      command: "zotlit:query",
      request: { from: "annotations" },
      ok: true,
      truncated: false,
    });
    const parents = ATTACHMENTS.filter(
      (attachment) => attachment.parentItemID === annotationItem.itemID,
    );
    const expected = ANNOTATIONS.filter((annotation) =>
      parents.some((parent) => parent.itemID === annotation.parentItemID),
    );
    expect(report.returnedCount).toBe(expected.length);
    expect(report.rows!.map((row) => row.indexedKey).toSorted()).toEqual(
      expected.map((annotation) => annotation.key).toSorted(),
    );
    expect(report.rows![0]).toMatchObject({
      itemIndexedKey: annotationItem.key,
      attachmentIndexedKey: anyString,
      values: {
        type: anyString,
        colorName: anyString,
        pageIndex: anyNumber,
        "item.title": annotationItem.title,
        attachment: { path: anyString, exists: true },
      },
    });
    expect(report.rows![0]!.values).not.toHaveProperty("position");
    const filtered = JSON.parse(
      await cliCommand(queryVaultId, "zotlit:query", {
        args: {
          from: "annotations",
          filter: `item.indexedKey == "${annotationItem.key}" && type == "image" && item.title == ${JSON.stringify(annotationItem.title)}`,
          fields: "type,item.title,item.date",
          sort: "pageIndex",
          limit: "all",
        },
      }),
    ) as ItemQueryReport;
    expect(filtered).toMatchObject({
      ok: true,
      command: "zotlit:query",
    });
    expect(filtered.rows!.map((row) => row.indexedKey).toSorted()).toEqual(
      expected
        .filter((annotation) => annotation.type === 3)
        .map((annotation) => annotation.key)
        .toSorted(),
    );
    const schema = JSON.parse(
      await cliCommand(queryVaultId, "zotlit:query-schema", {
        args: { from: "annotations" },
      }),
    ) as ItemQuerySchemaReport;
    expect(schema).toMatchObject({
      contractVersion: 4,
      command: "zotlit:query-schema",
      ok: true,
      schema: { url: stringContaining("/query.schema.json") },
      defaults: {
        annotations: {
          fields: arrayContaining(["type", "item.title"]),
          limit: 100,
        },
      },
    });
    const catalog = JSON.parse(
      await readFile(
        join(workspaceRoot, "packages/item-query/generated/query.schema.json"),
        "utf8",
      ),
    ) as { datasets: { annotations: { fields: object[] } } };
    expect(catalog.datasets.annotations.fields).toContainEqual({
      path: "item.title",
      type: "string",
      filter: "string",
      projection: true,
      group: true,
      sort: true,
    });
    const invalid = JSON.parse(
      await cliCommand(queryVaultId, "zotlit:query", {
        args: { from: "annotations", filter: "item.title.startsWith(1)" },
      }),
    ) as ItemQueryReport;
    expect(invalid).toMatchObject({
      contractVersion: 4,
      command: "zotlit:query",
      ok: false,
      diagnostic: {
        code: "wrong-argument-type",
        location: { argument: "filter", span: { from: 22, to: 23 } },
      },
    });

    const positions = JSON.parse(
      await cliCommand(queryVaultId, "zotlit:query", {
        args: {
          from: "annotations",
          filter: `${JSON.stringify([annotationItem.key, positionDocumentItem.key])}.contains(item.indexedKey)`,
          fields: "position",
          limit: "all",
        },
      }),
    ) as ItemQueryReport;
    expect(positions).toMatchObject({ ok: true, truncated: false });
    const byKey = Object.fromEntries(
      positions.rows!.map((row) => [row.indexedKey, row.values.position]),
    );
    expect(byKey).toMatchObject({
      HIGHLGHT: { kind: "pdf-rects" },
      EPUBAN22: { kind: "epub-cfi" },
      SNAPAN22: { kind: "snapshot-css" },
    });
  });

  it("runs every zotlit:query-guide example on the Fixture", async () => {
    const guide = await cliCommand(run.vaultId, "zotlit:query-guide");
    const prefix = "obsidian zotlit:query ";
    const examples = guide
      .split("\n")
      .map((line) => line.trim())
      .filter(
        (line) =>
          line.startsWith(prefix) && !line.slice(prefix.length).startsWith("["),
      );
    expect(examples.length).toBeGreaterThan(10);
    const searchExampleFinds = new Map<
      (typeof SEARCH_GUIDE_EXAMPLES)[number],
      number
    >();
    for (const line of examples) {
      const tokens: string[] = [];
      let token = "";
      let quoted = false;
      for (const char of line.slice(prefix.length)) {
        if (char === "'") quoted = !quoted;
        else if (char === " " && !quoted) {
          if (token) tokens.push(token);
          token = "";
        } else token += char;
      }
      if (token) tokens.push(token);
      const call = async () =>
        JSON.parse(
          await cli([`vault=${run.vaultId}`, "zotlit:query", ...tokens]),
        ) as ItemQueryReport;
      const result = tokens.some((part) => part.startsWith("search="))
        ? await readUntil(
            call,
            (answer) => !answer.ok || searchSettled(answer),
            {
              what: `the indexes of the guide example ${line} to be built with every change`,
              tries: 120,
            },
          )
        : await call();
      expect(result, line).toMatchObject({
        contractVersion: 4,
        command: "zotlit:query",
        ok: true,
        warnings: [],
      });
      const searchExample = SEARCH_GUIDE_EXAMPLES.find(
        (example) =>
          Object.entries(example)
            .map(([name, value]) => `${name}=${value}`)
            .join("\n") === tokens.join("\n"),
      );
      if (searchExample)
        searchExampleFinds.set(
          searchExample,
          (result.groups ?? result.rows ?? []).length,
        );
    }
    expect(
      SEARCH_GUIDE_EXAMPLES.map((example) => ({
        example,
        found: searchExampleFinds.get(example) ?? 0,
      })).filter(({ found }) => found === 0),
    ).toEqual([]);
    for (const topic of [
      "datasets",
      "filter",
      "search",
      "fields",
      "sort",
      "group",
      "results",
      "schema",
      "cancel",
    ]) {
      const text = await cliCommand(run.vaultId, "zotlit:query-guide", {
        args: { topic },
      });
      expect(guide).toContain(text);
      expect(text.length).toBeLessThan(guide.length);
    }
  });

  it("describes ZotLit Query through zotlit:query-schema", async () => {
    const version = await obRun(
      run.vaultId,
      async ({ app }) => {
        return app.plugins.plugins.zotlit!.manifest.version;
      },
      undefined,
    );
    const answer = JSON.parse(
      await cliCommand(run.vaultId, "zotlit:query-schema"),
    ) as ItemQuerySchemaReport;

    expect(answer).toMatchObject({
      contractVersion: 4,
      command: "zotlit:query-schema",
      ok: true,
      schema: {
        url: `https://github.com/aidenlx/zotlit/releases/download/res-${version}/query.schema.json`,
        fileName: `zotlit-query-${version}.schema.json`,
      },
      defaults: {
        items: {
          fields: ["itemType", "title", "creators", "date", "dateModified"],
          sort: [{ field: "dateModified", direction: "desc" }],
          limit: 100,
          library: { source: "library-scope" },
        },
      },
    });
    expect(answer.customFields).toEqual(expect.any(Array));
    expect(Object.keys(answer.schema!)).toEqual(["url", "fileName"]);
    const catalog = JSON.parse(
      await readFile(
        join(workspaceRoot, "packages/item-query/generated/query.schema.json"),
        "utf8",
      ),
    ) as {
      datasets: Record<string, { fields: object[] }>;
      functions: { name: string }[];
      types: string[];
      methods: object[];
    };
    expect(catalog.datasets.items!.fields).toContainEqual({
      path: "title",
      type: "string",
      filter: "string",
      projection: true,
      group: true,
      sort: true,
    });
    for (const dataset of ["items", "attachments", "annotations"])
      for (const path of ["indexedKey", "key"])
        expect(catalog.datasets[dataset]!.fields).toContainEqual(
          expect.objectContaining({ path, projection: true, sort: true }),
        );
    expect(catalog.datasets.attachments!.fields).toContainEqual(
      expect.objectContaining({
        path: "fileType",
        projection: true,
        filter: "string",
        sort: true,
        group: true,
        valueForms: ["pdf", "epub", "web", "other"],
      }),
    );
    expect(catalog.functions.map(({ name }) => name)).toContain("today");
    expect(catalog.types).toContain("regexp");
    expect(catalog.methods).toContainEqual(
      expect.objectContaining({
        name: "filter",
        on: "list",
        scope: ["value", "index"],
      }),
    );
  });

  it("rejects unavailable datasets and the removed libraries parameter through zotlit:query", async () => {
    const unsupported: unknown = JSON.parse(
      await cliCommand(run.vaultId, "zotlit:query", {
        args: { from: "unknown" },
      }),
    );
    expect(unsupported).toMatchObject({
      ok: false,
      diagnostic: {
        code: "invalid-argument",
        expected: ["items", "attachments", "annotations"],
      },
    });
    const removed: unknown = JSON.parse(
      await cliCommand(run.vaultId, "zotlit:query", {
        args: { libraries: "all" },
      }),
    );
    expect(removed).toMatchObject({
      ok: false,
      diagnostic: { hint: stringContaining("No correction"), suggestions: [] },
    });
  });

  it("answers an invalid zotlit:query with the code, location, and hint", async () => {
    for (const [name, value] of [
      ["filter", 'title == "no such item"'],
      ["limit", "all"],
    ] as const) {
      const malformed = JSON.parse(
        await cliCommand(run.vaultId, "zotlit:query", {
          args: { [`--${name}`]: value },
        }),
      ) as ItemQueryReport;
      expect(malformed).toMatchObject({
        ok: false,
        diagnostic: {
          code: "invalid-argument",
          details: { parameter: `--${name}` },
        },
      });
    }
    const answer = JSON.parse(
      await cliCommand(run.vaultId, "zotlit:query", {
        args: {
          filter: "title.startsWith(1)",
        },
      }),
    ) as ItemQueryReport;

    expect(answer).toMatchObject({
      contractVersion: 4,
      command: "zotlit:query",
      ok: false,
      diagnostic: {
        code: "wrong-argument-type",
        location: { argument: "filter", span: { from: 17, to: 18 } },
        found: "a number",
        expected: ["a string"],
      },
    });
  });

  it("reports zotlit:query syntax, unknown names, and never-true warnings", async () => {
    const query = async (filter: string) =>
      JSON.parse(
        await cliCommand(run.vaultId, "zotlit:query", {
          args: { filter, fields: "[]", limit: "1" },
        }),
      ) as ItemQueryReport;
    for (const probe of [
      {
        filter: 'itemType == "book" AND date.year > 2010',
        code: "invalid-filter",
        at: "AND",
        suggestion: 'itemType == "book" && date.year > 2010',
      },
      {
        filter: "year > 2015",
        code: "unknown-field",
        at: "year",
        suggestion: "date.year > 2015",
      },
    ]) {
      const answer = await query(probe.filter);
      expect(answer).toMatchObject({
        contractVersion: 4,
        command: "zotlit:query",
        ok: false,
      });
      expectQueryDiagnostic(answer.diagnostic, { ...probe, severity: "error" });
    }

    const probe = {
      filter: 'tags == "bulk"',
      code: "never-true",
      at: 'tags == "bulk"',
      suggestion: 'tags.contains("bulk")',
    };
    const answer = await query(probe.filter);
    expect(answer).toMatchObject({
      contractVersion: 4,
      command: "zotlit:query",
      ok: true,
      returnedCount: 0,
      rows: [],
      truncated: false,
    });
    expect(answer.warnings).toHaveLength(1);
    expectQueryDiagnostic(answer.warnings?.[0], {
      ...probe,
      severity: "warning",
    });
    expect(Object.keys(answer).indexOf("warnings")).toBeLessThan(
      Object.keys(answer).indexOf("rows"),
    );
  });

  it("reports zotlit:query from=annotations syntax, unknown names, and never-true warnings", async () => {
    const query = async (filter: string) =>
      JSON.parse(
        await cliCommand(run.vaultId, "zotlit:query", {
          args: { from: "annotations", filter, fields: "[]", limit: "1" },
        }),
      ) as ItemQueryReport;
    for (const probe of [
      {
        filter: 'type == "image" AND item.date.year > 2010',
        code: "invalid-filter",
        at: "AND",
        suggestion: 'type == "image" && item.date.year > 2010',
      },
      {
        filter: 'pageLable == "1"',
        code: "unknown-field",
        at: "pageLable",
        suggestion: 'pageLabel == "1"',
      },
    ]) {
      const answer = await query(probe.filter);
      expect(answer).toMatchObject({
        contractVersion: 4,
        command: "zotlit:query",
        ok: false,
      });
      expectQueryDiagnostic(answer.diagnostic, { ...probe, severity: "error" });
    }

    const probe = {
      filter: 'tags == "bulk"',
      code: "never-true",
      at: 'tags == "bulk"',
      suggestion: 'tags.contains("bulk")',
    };
    const answer = await query(probe.filter);
    expect(answer).toMatchObject({
      contractVersion: 4,
      command: "zotlit:query",
      ok: true,
      returnedCount: 0,
      rows: [],
      truncated: false,
    });
    expect(answer.warnings).toHaveLength(1);
    expectQueryDiagnostic(answer.warnings?.[0], {
      ...probe,
      severity: "warning",
    });
    expect(Object.keys(answer).indexOf("warnings")).toBeLessThan(
      Object.keys(answer).indexOf("rows"),
    );
  });

  it("rejects retired ZotLit Query selectors without a placeholder correction", async () => {
    for (const parameter of ["item", "attachment"]) {
      const result = JSON.parse(
        await cliCommand(run.vaultId, "zotlit:query", {
          args: {
            from: "annotations",
            [parameter]: "QANITM22",
            library: "personal",
          },
        }),
      ) as ItemQueryReport;
      expect(result).toMatchObject({
        ok: false,
        diagnostic: {
          code: "invalid-argument",
          location: { argument: parameter },
          hint: stringContaining("No correction"),
          suggestions: [],
        },
      });
      expect(result.diagnostic!.report.at(-1)).toBe(result.diagnostic!.hint);
    }
  });

  it("discovers Collection paths with zotlit:query-values and warns about unknown paths", async () => {
    const listing = JSON.parse(
      await cliCommand(run.vaultId, "zotlit:query-values", {
        args: { kind: "collections", library: "personal", limit: "all" },
      }),
    ) as {
      ok: boolean;
      contractVersion: number;
      values: { library: string; values: string[]; truncated: boolean }[];
    };
    expect(listing).toMatchObject({
      ok: true,
      contractVersion: 4,
      values: [{ library: "personal", truncated: false }],
    });
    const collection = COLLECTIONS.find(({ key }) => key === "PERSCHLD")!;
    const parent = COLLECTIONS.find(
      ({ collectionID }) => collectionID === collection.parentCollectionID,
    )!;
    const path = listing.values[0]!.values.find(
      (value) => value === `${parent.name}/${collection.name}`,
    );
    expect(path).toBeDefined();
    const found = JSON.parse(
      await cliCommand(run.vaultId, "zotlit:query", {
        args: {
          library: "personal",
          filter: `collections.within(${JSON.stringify(path)})`,
          fields: "[]",
          limit: "all",
        },
      }),
    ) as ItemQueryReport;
    expect(found.ok).toBe(true);
    expect(found.returnedCount).toBeGreaterThan(0);
    expect(found.warnings).toEqual([]);
    const wrong = path!.toUpperCase();
    expect(wrong).not.toBe(path);
    const unknown = JSON.parse(
      await cliCommand(run.vaultId, "zotlit:query", {
        args: {
          library: "personal",
          filter: `collections.within(${JSON.stringify(wrong)})`,
          fields: "[]",
        },
      }),
    ) as ItemQueryReport;
    expect(unknown).toMatchObject({
      ok: true,
      rows: [],
      warnings: [
        { code: "unknown-collection", severity: "warning", found: wrong },
      ],
    });
    const correction = `filter='collections.within(${JSON.stringify(path)})'`;
    expect(unknown.warnings![0]!.suggestions[0]).toBe(correction);
    expect(unknown.warnings![0]!.hint).toBe(`Try: ${correction}`);
  });

  it("warns for a ZotLit Query Indexed Key outside the Target Libraries", async () => {
    const groupLibrary = LIBRARIES.find((library) => library.groupID !== null)!;
    const groupItem = ITEMS.find(
      (item) => item.libraryID === groupLibrary.libraryID,
    )!;
    const indexedKey = `${groupItem.key}g${groupLibrary.groupID}`;
    const result = JSON.parse(
      await cliCommand(run.vaultId, "zotlit:query", {
        args: {
          library: "personal",
          filter: `indexedKey == "${indexedKey}"`,
          fields: "[]",
          limit: "all",
        },
      }),
    ) as ItemQueryReport;
    expect(result).toMatchObject({
      ok: true,
      rows: [],
      returnedCount: 0,
      truncated: false,
      libraries: [{ type: "personal" }],
      request: { library: ["personal"] },
      warnings: [
        {
          code: "key-outside-target-libraries",
          severity: "warning",
          found: indexedKey,
          suggestions: [`library=personal,group:${groupLibrary.groupID}`],
        },
      ],
    });
  });

  it("answers a -- token on a required or format parameter with the zotlit decoder's diagnostic", async () => {
    const resolved = JSON.parse(
      await cliCommand(run.vaultId, "zotlit:resolve", {
        args: { "--file": "/tmp/a.md" },
      }),
    ) as { errors: { code: string; message: string }[] };
    expect(resolved.errors).toEqual([
      {
        code: "flags-invalid",
        message: stringContaining("use file=<value>"),
      },
    ]);

    const data = JSON.parse(
      await cli([
        `vault=${run.vaultId}`,
        "zotlit:template-data",
        "root=note",
        "key=ABCD2345",
        "--json",
      ]),
    ) as unknown;
    expect(data).toMatchObject({
      ok: false,
      diagnostic: {
        code: "INVALID_SELECTOR",
        details: { parameter: "--json" },
      },
    });
  });

  it("sorts titles in the pinned ZotLit Query string order", async () => {
    const answer = JSON.parse(
      await cliCommand(run.vaultId, "zotlit:query", {
        args: {
          filter:
            '["Zebra", "apple", "Éclair", "eclair", "10", "9"].contains(title)',
          fields: "title",
          sort: "title",
          limit: "all",
        },
      }),
    ) as ItemQueryReport;

    expect(answer.ok).toBe(true);
    expect(answer.rows!.map((row) => row.values.title)).toEqual([
      "10",
      "9",
      "apple",
      "eclair",
      "Éclair",
      "Zebra",
    ]);
  });
  it("keeps the annotation cards while a refresh reloads the database", async () => {
    const autoRefresh = await obRun(
      run.vaultId,
      async ({ zotlit }) => {
        return String(
          zotlit.services.bridge.runSync(zotlit.services.settings.current)[
            "zotero.auto-refresh"
          ],
        );
      },
      undefined,
    );
    await using cleanup = new AsyncDisposableStack();
    await obRun(
      run.vaultId,
      async ({ zotlit }) => {
        zotlit.services.bridge.runSync(
          zotlit.services.settings.update({ "zotero.auto-refresh": false }),
        );
      },
      undefined,
    );
    cleanup.defer(async () => {
      await obRun(
        run.vaultId,
        async ({ zotlit }, { autoRefreshEnabled }) => {
          zotlit.services.bridge.runSync(
            zotlit.services.settings.update({
              "zotero.auto-refresh": autoRefreshEnabled,
            }),
          );
        },
        { autoRefreshEnabled: autoRefresh === "true" },
      );
    });
    await obRun(
      run.vaultId,
      async ({ zotlit, page: pageHelpers }) => {
        pageHelpers.scratch.zotlitE2EChanged = 0;
        pageHelpers.scratch.zotlitE2EOffChanged =
          zotlit.services.bridge.subscribe(
            zotlit.services.zoteroReads.events,
            function (event) {
              if (event._tag === "changed")
                pageHelpers.scratch.zotlitE2EChanged!++;
            },
          );
      },
      undefined,
    );
    cleanup.defer(async () => {
      await obRun(
        run.vaultId,
        async ({ page: pageHelpers }) => {
          pageHelpers.scratch.zotlitE2EOffChanged!();
          delete pageHelpers.scratch.zotlitE2EOffChanged;
          delete pageHelpers.scratch.zotlitE2EChanged;
        },
        undefined,
      );
    });
    cleanup.defer(async () => {
      await obRun(
        run.vaultId,
        async ({ page: pageHelpers }) => {
          await pageHelpers.scratch.zotlitE2ESidebar?.cleanup.disposeAsync();
          delete pageHelpers.scratch.zotlitE2ESidebar;
        },
        undefined,
      );
    });
    expect(
      await obRun(
        run.vaultId,
        async ({ app, page: pageHelpers }, { annotationItemKey }) => {
          const { until } = pageHelpers;
          await using cleanup = new AsyncDisposableStack();
          const leaf = cleanup.adopt(app.workspace.getRightLeaf(true), (leaf) =>
            leaf!.detach(),
          );
          await leaf!.setViewState({
            type: "zotero-annotation-view",
            state: { followMode: "pinned", pinnedItemKey: annotationItemKey },
          });
          const view = leaf!.view;
          await (
            view as import("@zotlit/query-views/desktop/annot-view/view.tsx").AnnotationView
          ).read;
          const count = () =>
            (
              view as import("obsidian").ItemView
            ).contentEl.querySelectorAll<HTMLElement>(".zt-annot-card").length;
          await until("sidebar cards", () => count() > 0, 5000).catch(() => {});
          const observer = new MutationObserver(() => {
            watch.least = Math.min(watch.least, count());
          });
          cleanup.defer(() => observer.disconnect());
          observer.observe((view as import("obsidian").ItemView).contentEl, {
            childList: true,
            subtree: true,
          });
          const watch = {
            before: count(),
            least: count(),
            observer,
            cleanup: cleanup.move(),
          };
          pageHelpers.scratch.zotlitE2ESidebar = watch;
          return watch.before;
        },
        { annotationItemKey: annotationItem.key },
      ),
    ).toBe(attachmentAnnotations.length);
    const refresh = () => startDatabaseRefresh(run.vaultId);
    const save = (saved: SavedTitle) =>
      writeTitleAsZoteroSaves(
        e2eFixture.databasePath,
        { libraryID: targetItem.libraryID, key: targetItem.key },
        saved,
      );
    const finds = (query: string) =>
      obRunUntil(
        run.vaultId,
        async ({ zotlit }, { query, targetItemId }) => {
          const hits = await zotlit.services.itemLookup.search(query);
          return hits.some(function (hit) {
            return hit.item.itemID === targetItemId;
          });
        },
        { query, targetItemId: targetItem.itemID },
        {
          what: "the target item to appear in item lookup results after the database refresh",
        },
      );

    const original = save({
      title: "Refresh probe zqxv",
      dateModified: "2031-01-01 00:00:00",
      clientDateModified: null,
    });
    cleanup.defer(async () => {
      save(original);
      await refresh();
      await finds(targetItem.title);
    });
    await refresh();
    await obRunUntil(
      run.vaultId,
      async ({ page: pageHelpers }) => {
        return pageHelpers.scratch.zotlitE2EChanged! >= 1;
      },
      undefined,
      { what: "the refresh to be counted in the page scratch" },
    );
    await finds("zqxv");
    expect(
      await obRun(
        run.vaultId,
        async ({ page: pageHelpers }) => {
          return JSON.stringify({
            least: pageHelpers.scratch.zotlitE2ESidebar!.least,
            now:
              pageHelpers.scratch.zotlitE2ESidebar!.observer != null &&
              document.querySelectorAll<HTMLElement>(
                ".workspace-leaf .zt-annot-card",
              ).length > 0,
          });
        },
        undefined,
      ),
    ).toBe(JSON.stringify({ least: attachmentAnnotations.length, now: true }));
  });

  it("updates the search index with 10,000 new items in batches while search answers, then inserts a citation from it", async () => {
    expect(
      await obRun(
        run.vaultId,
        async ({ zotlit }, { searchQuery, annotationItemId }) => {
          const hits = await zotlit.services.itemLookup.search(searchQuery);
          return hits.some(function (hit) {
            return hit.item.itemID === annotationItemId;
          });
        },
        {
          searchQuery: "simple rules",
          annotationItemId: annotationItem.itemID,
        },
      ),
    ).toBe(true);
    await using cleanup = new AsyncDisposableStack();

    const corpus = syntheticTitles(SYNTHETIC_CORPUS_SIZE);
    const lastTitleQuery = `${SYNTHETIC_MARKER} ${corpus.at(-1)!.split(" ").at(-1)!}`;
    const heapBefore = await rendererHeap(run.vaultId);
    await using frames = await recordFrames(run.vaultId);
    const added = addMyLibraryItems(e2eFixture.databasePath, corpus);
    const lastItemID = added.firstItemID + corpus.length - 1;
    cleanup.defer(async () => {
      added[Symbol.dispose]();
      await startDatabaseRefresh(run.vaultId);
      await obRunUntil(
        run.vaultId,
        async ({ zotlit }, { lastTitleQuery, lastItemID }) => {
          const hits = await zotlit.services.itemLookup.search(lastTitleQuery);
          return hits.some(function (hit) {
            return hit.item.itemID === lastItemID;
          });
        },
        { lastTitleQuery, lastItemID },
        {
          ready: (value) => value === false,
          what: "the last item to drop out of item lookup results for the title query",
        },
      );
    });
    await startDatabaseRefresh(run.vaultId);
    const rebuild = (await obRun(
      run.vaultId,
      async ({ zotlit }, { lastTitleQuery, lastItemID, annotationItemId }) => {
        const lookup = zotlit.services.itemLookup;
        const has = function (
          hits: Awaited<ReturnType<typeof lookup.search>>,
          id: number,
        ) {
          return hits.some(function (hit) {
            return hit.item.itemID === id;
          });
        };
        const start = performance.now();
        const waits = [];
        let staleMisses = 0;
        while (performance.now() - start < 60000) {
          if (has(await lookup.search(lastTitleQuery), lastItemID))
            return {
              builtMs: Math.round(performance.now() - start),
              polls: waits.length,
              staleMisses: staleMisses,
              waitMedianMs: waits.sort(function (a, b) {
                return a - b;
              })[waits.length >> 1],
              waitMaxMs: waits.at(-1),
            };
          const t0 = performance.now();
          if (!has(await lookup.search("simple rules"), annotationItemId))
            staleMisses++;
          waits.push(Math.round((performance.now() - t0) * 10) / 10);
          await new Promise(function (resolve) {
            setTimeout(resolve, 10);
          });
        }
        return { builtMs: null };
      },
      { lastTitleQuery, lastItemID, annotationItemId: annotationItem.itemID },
      { timeoutMs: 90000 },
    )) as {
      builtMs: number | null;
      polls: number;
      staleMisses: number;
      waitMedianMs: number;
      waitMaxMs: number;
    };
    const painted = await frames.read();
    const heapGrowth = (await rendererHeap(run.vaultId)) - heapBefore;
    console.info("Search index update, 10,000 new Items", {
      ...rebuild,
      ...painted,
      rendererHeapGrowthMB: Math.round(heapGrowth / 1e5) / 10,
    });
    expect(rebuild.builtMs).not.toBeNull();
    expect(rebuild.polls).toBeGreaterThan(0);
    expect(rebuild.staleMisses).toBe(0);
    expect(painted.frames).toBeGreaterThan(1);
    checkPerformanceBudgets(() => {
      expect(painted.longestTaskMs).toBeLessThanOrEqual(100);
    });
    expect(heapGrowth).toBeLessThan((corpus.length * 1000) / 4);

    const words = corpus[123]!.split(" ");
    const queries = [
      "k",
      words[2]!,
      `${SYNTHETIC_MARKER} ${words[3]!}`,
      `Synthauthor${added.firstItemID + 12}`,
      lastTitleQuery,
    ];
    const timings = (await obRun(
      run.vaultId,
      async ({ zotlit }, { queries }) => {
        const lookup = zotlit.services.itemLookup;
        const out: Record<
          string,
          { hits: number; medianMs: number; p95Ms: number }
        > = {};
        for (let query of queries) {
          const times = [];
          let hits = 0;
          for (let i = 0; i < 21; i++) {
            const t0 = performance.now();
            hits = (await lookup.search(query)).length;
            times.push(performance.now() - t0);
          }
          times.sort(function (a, b) {
            return a - b;
          });
          out[query] = {
            hits: hits,
            medianMs: Math.round(times[10]! * 10) / 10,
            p95Ms: Math.round(times[19]! * 10) / 10,
          };
        }
        return out;
      },
      { queries },
      { timeoutMs: 90000 },
    )) as Record<string, { hits: number; medianMs: number; p95Ms: number }>;
    console.info("Search index queries, 10,000 new Items", timings);
    for (const query of queries)
      expect(timings[query]!.hits).toBeGreaterThan(0);

    await obRun(
      run.vaultId,
      async ({ page: pageHelpers }) => {
        // oxlint-disable-next-line typescript/unbound-method -- the original method is wrapped in a Proxy and restored by identity
        const original = Worker.prototype.postMessage;
        const requests: { count: number; snapshot: string }[] = [];
        interface DisplayRefsRequest {
          tag?: unknown;
          payload: { itemIDs: number[]; snapshot: string };
        }
        Worker.prototype.postMessage = new Proxy(original, {
          apply(
            target,
            receiver,
            args: [unknown, StructuredSerializeOptions?],
          ) {
            const request = (
              args[0] as [unknown, DisplayRefsRequest?] | undefined
            )?.[1];
            if (request?.tag === "DisplayRefs")
              requests.push({
                count: request.payload.itemIDs.length,
                snapshot: request.payload.snapshot,
              });
            return Reflect.apply(target, receiver, args);
          },
        });
        pageHelpers.scratch.zotlitE2EClassifyRequests = {
          requests,
          restore: () => {
            Worker.prototype.postMessage = original;
          },
        };
      },
      undefined,
    );
    try {
      expect(
        await obRun(
          run.vaultId,
          async ({ app }) => {
            return app.commands.executeCommandById("zotlit:update-all-notes");
          },
          undefined,
        ),
      ).toBe(true);
      await obRunUntil(
        run.vaultId,
        async (_context, { confirmButtonLabel }) => {
          return Array.from(
            activeDocument.querySelectorAll<HTMLElement>(".modal button"),
          ).some((button) => button.textContent.trim() === confirmButtonLabel);
        },
        { confirmButtonLabel: run.m.batch_update_confirm_button() },
        { what: "the modal button labelled with the confirm label to appear" },
      );
      const requests = (await obRun(
        run.vaultId,
        async ({ page: pageHelpers }) => {
          return pageHelpers.scratch.zotlitE2EClassifyRequests!.requests;
        },
        undefined,
      )) as { count: number; snapshot: string }[];
      expect(
        requests.reduce((total, request) => total + request.count, 0),
      ).toBeGreaterThanOrEqual(SYNTHETIC_CORPUS_SIZE);
      expect(requests.every(({ count }) => count <= 500)).toBe(true);
      expect(requests[0]?.snapshot).toBeDefined();
      expect(new Set(requests.map(({ snapshot }) => snapshot)).size).toBe(1);
    } finally {
      await clickModalButton(run.vaultId, run.m.modal_cancel());
      await obRun(
        run.vaultId,
        async ({ page: pageHelpers }) => {
          pageHelpers.scratch.zotlitE2EClassifyRequests!.restore();
          delete pageHelpers.scratch.zotlitE2EClassifyRequests;
        },
        undefined,
      );
    }

    const source = "Citation suggester source.md";
    await obRun(
      run.vaultId,
      async ({ app }, { notePath }) => {
        const file = await app.vault.create(notePath, "");
        const leaf = app.workspace.getLeaf(true);
        await leaf.openFile(file, { state: { mode: "source", source: true } });
        (leaf.view as import("obsidian").MarkdownView).editor.focus();
      },
      { notePath: source },
    );
    cleanup.defer(async () => {
      await obRun(
        run.vaultId,
        async ({ app }, { source }) => {
          const file = app.vault.getAbstractFileByPath(source)!;
          for (let leaf of app.workspace.getLeavesOfType("markdown"))
            if ((leaf.view as import("obsidian").FileView).file === file)
              leaf.detach();
          await app.fileManager.trashFile(file);
        },
        { source },
      );
    });

    expect(
      await obRun(
        run.vaultId,
        async ({ app, page: pageHelpers }, { source, typedKeys }) => {
          const cm = (
            app.workspace.getLeavesOfType("markdown").find(function (leaf) {
              return (
                (leaf.view as import("obsidian").FileView).file?.path === source
              );
            })!.view as import("obsidian").MarkdownView
          ).editor.cm;
          const watch = { opened: false, closed: false };
          const observer = new MutationObserver(function (records) {
            for (const record of records)
              for (const node of record.removedNodes)
                if (
                  (node as Element).classList?.contains("suggestion-container")
                )
                  watch.closed = true;
          });
          try {
            for (let ch of typedKeys) {
              cm.dispatch(cm.state.replaceSelection(ch), {
                userEvent: "input.type",
              });
              await pageHelpers.observeFor(
                70,
                "a typing pace above the 50 ms suggest delay of the editor, so each key reaches the suggester, which stays open between keys",
              );
              if (
                !watch.opened &&
                activeDocument.querySelector<HTMLElement>(
                  ".suggestion-container",
                ) != null
              ) {
                watch.opened = true;
                observer.observe(activeDocument.body, {
                  childList: true,
                  subtree: true,
                });
              }
            }
          } finally {
            observer.disconnect();
          }
          return JSON.stringify(watch);
        },
        { source, typedKeys: "[@ten simple" },
      ),
    ).toBe(JSON.stringify({ opened: true, closed: false }));

    await obRunUntil(
      run.vaultId,
      async (_context, { annotationItemTitle }) => {
        return (
          !!Array.from(
            activeDocument.querySelectorAll<HTMLElement>(
              ".suggestion-container",
            ),
          ).at(-1) &&
          !Array.from(
            activeDocument.querySelectorAll<HTMLElement>(
              ".suggestion-container",
            ),
          )
            .at(-1)!
            .hasAttribute("aria-busy") &&
          !!Array.from(
            activeDocument.querySelectorAll<HTMLElement>(
              ".suggestion-container",
            ),
          )
            .at(-1)!
            .querySelector<HTMLElement>(".suggestion-item")
            ?.textContent.includes(annotationItemTitle)
        );
      },
      { annotationItemTitle: annotationItem.title },
      {
        what: "the citation suggestion list to settle on the annotation item as its first row",
      },
    );
    await obRun(
      run.vaultId,
      async (_context) => {
        const row = Array.from(
          activeDocument.querySelectorAll<HTMLElement>(".suggestion-container"),
        )
          .at(-1)!
          .querySelector<HTMLElement>(".suggestion-item")!;
        row.dispatchEvent(
          new (activeWindow as Window & typeof globalThis).MouseEvent(
            "mousemove",
            { bubbles: true },
          ),
        );
        row.dispatchEvent(
          new (activeWindow as Window & typeof globalThis).MouseEvent("click", {
            bubbles: true,
          }),
        );
      },
      undefined,
    );
    await obRunUntil(
      run.vaultId,
      async ({ app }, { source }) => {
        return (
          app.workspace.getLeavesOfType("markdown").find(function (leaf) {
            return (
              (leaf.view as import("obsidian").FileView).file?.path === source
            );
          })!.view as import("obsidian").MarkdownView
        ).editor.getValue();
      },
      { source },
      {
        ready: (value) => value === `[@${annotationItem.citationKey}]`,
        what: "the source note to contain the inserted citation for the annotation item",
      },
    );
  }, 180_000);

  it("finds a word inside a Chinese title with the search index of the installed Resource Pack, with the pack turned off", async () => {
    const pack = await obRun(
      run.vaultId,
      async ({ app }, { RESOURCE_PACK_ID }) => {
        return {
          version: app.plugins.manifests[RESOURCE_PACK_ID]?.version ?? null,
          loaded: RESOURCE_PACK_ID in app.plugins.plugins,
          enabledList: JSON.parse(
            await app.vault.adapter.read(
              `${app.vault.configDir}/community-plugins.json`,
            ),
          ) as string[],
        };
      },
      { RESOURCE_PACK_ID },
    );
    expect(pack.version).not.toBeNull();
    expect(pack.loaded).toBe(false);
    expect(pack.enabledList).not.toContain(RESOURCE_PACK_ID);

    await obRunUntil(
      run.vaultId,
      async ({ zotlit }, { searchTerm, firstItemID }) => {
        const hits = await zotlit.services.itemLookup.search(searchTerm);
        return hits.some(function (hit) {
          return hit.item.itemID === firstItemID;
        });
      },
      { searchTerm: "流域", firstItemID: CHINESE_TITLE_ITEM.itemID },
      {
        what: "the first item to appear in lookup results for a word inside its Chinese title",
      },
    );
    await obRunUntil(
      run.vaultId,
      ({ zotlit }) => zotlit.services.itemLookup.state()._tag,
      undefined,
      {
        ready: (tag) => tag === "Ready",
        what: "the state of search to be Ready once the search finds the item",
      },
    );
  }, 180_000);

  it("follows the Resource Pack that Obsidian updates, uninstalls, installs damaged and repairs during the session, names the plugin to install or update once per state, and lists the paper in the open Library View and Workbench item chooser once the pack is back", async () => {
    await using cleanup = new AsyncDisposableStack();
    const componentRow = run.m.settings_search_tokenizer_name();
    const packVersion = await obRun(
      run.vaultId,
      ({ app }, { RESOURCE_PACK_ID }) =>
        app.plugins.manifests[RESOURCE_PACK_ID]!.version,
      { RESOURCE_PACK_ID },
    );
    const rowShows = (expected: string, what: string) =>
      settingRowShows(run.vaultId, { rowName: componentRow, expected, what });
    const searchShows = async (
      searchTerm: string,
      expected: { found: boolean; notice: string | null },
      what: string,
    ) => {
      await obRunUntil(
        run.vaultId,
        async ({ zotlit }, { searchTerm, firstItemID }) => {
          using session = zotlit.services.itemLookup.openSession();
          const hits = await session.search(searchTerm);
          const state = session.state();
          return {
            found: hits.some(function (hit) {
              return hit.item.itemID === firstItemID;
            }),
            notice:
              state._tag === "Idle" || state._tag === "Ready"
                ? null
                : state._tag === "ComponentMissing"
                  ? state.cause.kind
                  : state._tag,
          };
        },
        { searchTerm, firstItemID: CHINESE_TITLE_ITEM.itemID },
        {
          ready: (value) =>
            value.found === expected.found && value.notice === expected.notice,
          what,
        },
      );
    };
    const wordInsideHits = (expected: boolean, what: string) =>
      searchShows("流域", { found: expected, notice: null }, what);
    const noticeOf = (sentence: string) =>
      sentence + run.m.settings_resource_pack_open();
    const packNotices = async (count: number, what: string) =>
      await obRunUntil(
        run.vaultId,
        async (_, { title }) => {
          return [...document.querySelectorAll<HTMLElement>(".notice")]
            .map((notice) => notice.textContent)
            .filter((text) => text.includes(title))
            .map((text) =>
              text.slice(text.indexOf(title) + title.length).trimStart(),
            );
        },
        { title: run.m.notice_resource_pack() },
        { ready: (value) => value.length === count, what },
      );
    const installPack = async (change: "none" | "compat" | "tokenizer") => {
      await obRun(
        run.vaultId,
        async ({ app, page: pageHelpers }, { change }) => {
          const dir = pageHelpers.scratch.zotlitE2EPackManifest!.dir!;
          const file = new Uint8Array(
            pageHelpers.scratch.zotlitE2EPackFile!.slice(0),
          );
          const head = new TextDecoder().decode(file.subarray(0, 4096));
          if (change === "compat") {
            const field = '"compat":';
            file[head.indexOf(field) + field.length]! += 1;
          } else if (change === "tokenizer") {
            const index = JSON.parse(
              head.slice(head.indexOf("{"), head.lastIndexOf("}") + 1),
            ) as { entries: { name: string; offset: number }[] };
            const at = index.entries.find(
              (entry) =>
                entry.name ===
                `search-tokenizer-${process.platform}-${process.arch}`,
            )!.offset;
            file[at] = file[at] === 0x41 ? 0x42 : 0x41;
          }
          await app.vault.adapter.writeBinary(`${dir}/main.js`, file.buffer);
          await app.plugins.loadManifest(dir);
          app.plugins.didChange();
        },
        { change },
        { timeoutMs: 60_000 },
      );
    };

    await keepRunPack(run.vaultId, { file: true });
    cleanup.defer(() =>
      restoreRunPack(run.vaultId, run.m.notice_resource_pack()),
    );

    await openProfilesSettings(run.vaultId, "settings_page_zotero");
    await rowShows(
      run.m.settings_resource_pack_status_ready({ version: packVersion }),
      "the Search component row to show the installed pack as ready",
    );
    await wordInsideHits(
      true,
      "a word inside the Chinese title to find its item with the installed pack",
    );

    await installPack("compat");
    await rowShows(
      run.m.settings_resource_pack_status_plugin_outdated(),
      "the open Search component row to name ZotLit as the plugin to update, with no restart",
    );
    await settingRowShows(run.vaultId, {
      rowName: run.m.settings_search_index_name(),
      expected: run.m.settings_resource_pack_status_plugin_outdated(),
      what: "the open Search index row to state the same as the Search component row",
    });
    expect(
      await obRunUntil(
        run.vaultId,
        async ({ zotlit }) => {
          const status = await zotlit.services.pandocEngine.runPromise(
            zotlit.services.pandocEngine.binary.current,
          );
          return status?.kind ?? null;
        },
        undefined,
        {
          ready: (value) => value === "plugin-outdated",
          what: "the Pandoc engine to state the pack as too new",
        },
      ),
    ).toBe("plugin-outdated");
    expect(
      (
        await pressSettingRowAction(run.vaultId, {
          rowName: componentRow,
          actionLabel: run.m.settings_resource_pack_open(),
        })
      ).opened,
    ).toEqual(["obsidian://show-plugin?id=zotlit"]);
    await searchShows(
      "流域",
      { found: false, notice: "plugin-outdated" },
      "the search to list no item and to name ZotLit as the plugin to update while the pack is too new",
    );
    await searchShows(
      "长江流域",
      { found: false, notice: "plugin-outdated" },
      "a second search to show the same guidance with no second notice",
    );
    expect(
      await packNotices(1, "one notice for the pack that is too new"),
    ).toEqual([
      noticeOf(run.m.settings_resource_pack_status_plugin_outdated()),
    ]);

    await obRun(
      run.vaultId,
      async ({ app }, { RESOURCE_PACK_ID }) => {
        delete app.plugins.manifests[RESOURCE_PACK_ID];
        app.plugins.didChange();
      },
      { RESOURCE_PACK_ID },
    );
    await rowShows(
      run.m.settings_resource_pack_status_absent(),
      "the open Search component row to show that no pack is installed, with no restart",
    );
    await settingRowShows(run.vaultId, {
      rowName: run.m.settings_search_index_name(),
      expected: run.m.item_search_component_missing(),
      what: "the open Search index row to show that no pack is installed, with no restart",
    });
    await searchShows(
      "流域",
      { found: false, notice: "pack-absent" },
      "the search to list no item and to name the Resource Pack to install once the pack is gone",
    );
    await searchShows(
      "长江流域",
      { found: false, notice: "pack-absent" },
      "the whole Chinese title to list no item either once the pack is gone",
    );
    expect(
      await packNotices(2, "a second notice, for the missing pack"),
    ).toEqual([
      noticeOf(run.m.settings_resource_pack_status_plugin_outdated()),
      noticeOf(run.m.settings_resource_pack_status_absent()),
    ]);

    await installPack("tokenizer");
    await rowShows(
      run.m.settings_resource_pack_status_damaged(),
      "the open Search component row to show the damaged pack, with no restart",
    );
    await searchShows(
      "流域",
      { found: false, notice: "pack-damaged" },
      "the search to list no item and to ask for a new install with the damaged pack",
    );
    expect(
      await packNotices(3, "a third notice, for the damaged pack"),
    ).toHaveLength(3);

    await installPack("none");
    await rowShows(
      run.m.settings_resource_pack_status_ready({ version: packVersion }),
      "the open Search component row to show the repaired pack as ready, with no restart",
    );
    await wordInsideHits(
      true,
      "a word inside the Chinese title to find its item again with the repaired pack",
    );
    expect(
      await obRun(
        run.vaultId,
        ({ app }, { noticeKey }) =>
          app.loadLocalStorage(noticeKey) as string[] | null,
        { noticeKey: PACK_NOTICE_KEY },
      ),
    ).toEqual(["plugin-outdated", "pack-absent", "pack-damaged"]);
    expect(await packNotices(3, "no further notice")).toHaveLength(3);

    const query = "流域";
    const searchNote = "Search while the pack is away.md";
    const template = `templates/${booksProfile.document}`;
    const guidanceText = run.m.item_search_component_missing();
    const libraryWasOpen = await obRun(
      run.vaultId,
      ({ app }) => app.workspace.getLeavesOfType("zotlit-library").length > 0,
    );
    cleanup.defer(() =>
      obRun(
        run.vaultId,
        async ({ app, page }, { path, libraryWasOpen }) => {
          const prompt =
            activeDocument.querySelector<HTMLElement>(".prompt-input");
          if (prompt !== null) page.input.legacyKeydown(prompt, "Escape");
          for (const leaf of app.workspace.getLeavesOfType("zotlit-library"))
            if (libraryWasOpen) {
              const input =
                leaf.view.containerEl.querySelector<HTMLInputElement>(
                  "[data-library-search] input",
                );
              if (input) {
                input.value = "";
                input.dispatchEvent(new Event("input", { bubbles: true }));
              }
            } else leaf.detach();
          for (const type of [
            "zotlit-template-workbench",
            "zotlit-template-data-explorer",
          ])
            app.workspace.detachLeavesOfType(type);
          for (const leaf of app.workspace.getLeavesOfType("markdown"))
            if (
              (leaf.view as import("obsidian").MarkdownView).file?.path === path
            )
              leaf.detach();
          const file = app.vault.getFileByPath(path);
          if (file) await app.vault.delete(file);
        },
        { path: searchNote, libraryWasOpen },
      ),
    );
    await wideWindow(cleanup);
    await obRun(
      run.vaultId,
      ({ app }, { RESOURCE_PACK_ID }) => {
        app.setting.close();
        delete app.plugins.manifests[RESOURCE_PACK_ID];
        app.plugins.didChange();
      },
      { RESOURCE_PACK_ID },
    );
    await searchShows(
      query,
      { found: false, notice: "pack-absent" },
      "the search to name the missing pack once the pack is gone a second time",
    );

    expect(
      await obRun(
        run.vaultId,
        async ({ app, page }, { path, query }) => {
          const file =
            app.vault.getFileByPath(path) ?? (await app.vault.create(path, ""));
          const leaf = app.workspace.getLeaf("tab");
          await leaf.openFile(file);
          app.workspace.setActiveLeaf(leaf, { focus: true });
          (leaf.view as import("obsidian").MarkdownView).editor.focus();
          app.commands.executeCommandById("zotlit:insert-citation");
          const input = await page.until("the insert citation dialog", () =>
            activeDocument.querySelector<HTMLInputElement>(".prompt-input"),
          );
          input.value = query;
          input.dispatchEvent(new Event("input", { bubbles: true }));
          const row = await page.until(
            "the guidance where the results would be",
            () =>
              activeDocument.querySelector<HTMLElement>(
                ".prompt-results .suggestion-empty:has(button)",
              ),
            15_000,
          );
          const text = row.textContent;
          const native = window.open;
          const opened: string[] = [];
          window.open = (url) => {
            opened.push(String(url));
            return null;
          };
          try {
            page.press(row.querySelector("button"), "the guidance action");
          } finally {
            window.open = native;
          }
          return { text, opened };
        },
        { path: searchNote, query },
      ),
    ).toEqual({
      text: `${guidanceText}${run.m.settings_resource_pack_open()}`,
      opened: [`obsidian://show-plugin?id=${RESOURCE_PACK_ID}`],
    });
    await obRunUntil(
      run.vaultId,
      () => activeDocument.querySelector(".prompt-input") === null,
      undefined,
      {
        what: "the insert citation dialog to close when its guidance opens the Resource Pack page",
      },
    );

    const libraryShows = (
      what: string,
      ready: (shown: {
        prompt: string | null;
        text: string | null;
        rows: string[];
      }) => boolean,
    ) =>
      obRunUntil(
        run.vaultId,
        ({ app }) => {
          const el =
            app.workspace.getLeavesOfType("zotlit-library")[0]?.view
              .containerEl;
          const prompt = el?.querySelector<HTMLElement>(
            "[data-library-empty][data-search-component]",
          );
          return {
            prompt: prompt?.getAttribute("data-search-component") ?? null,
            text: prompt?.textContent ?? null,
            rows: [
              ...(el?.querySelectorAll<HTMLElement>("[data-query-item-row]") ??
                []),
            ].map((row) => row.getAttribute("data-query-item-row")!),
          };
        },
        undefined,
        { ready, what },
      );
    await obRun(
      run.vaultId,
      async ({ app, page }, { query }) => {
        app.commands.executeCommandById("zotlit:open-library-view");
        const leaf = await page.until(
          "the Library View",
          () =>
            (
              app.workspace.getLeavesOfType(
                "zotlit-library",
              ) as (WorkspaceLeaf & {
                view: LibraryView;
              })[]
            )[0],
          30_000,
        );
        await leaf.view.query.settled;
        const input = leaf.view.contentEl.querySelector<HTMLInputElement>(
          "[data-library-search] input",
        )!;
        input.focus();
        input.value = query;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        await leaf.view.searched;
      },
      { query },
    );
    expect(
      await libraryShows(
        "the Library View to show the missing search component where the results would be",
        (shown) => shown.prompt !== null,
      ),
    ).toEqual({ prompt: "pack-absent", text: guidanceText, rows: [] });
    expect(
      await obRun(
        run.vaultId,
        async ({ app, page }) => {
          const el =
            app.workspace.getLeavesOfType("zotlit-library")[0]!.view
              .containerEl;
          const native = window.open;
          const opened: string[] = [];
          window.open = (url) => {
            opened.push(String(url));
            return null;
          };
          try {
            page.press(
              el.querySelector<HTMLElement>(
                '[data-library-empty-action="open-pack"]',
              ),
              "Open the Resource Pack from the Library search guidance",
            );
          } finally {
            window.open = native;
          }
          return opened;
        },
        undefined,
      ),
    ).toEqual([`obsidian://show-plugin?id=${RESOURCE_PACK_ID}`]);

    await obRun(
      run.vaultId,
      async ({ app }, { path, showPreview }) => {
        const leaf = app.workspace.getLeaf("tab");
        await leaf.setViewState({
          type: "zotlit-template-workbench",
          state: { file: path },
          active: true,
        });
        await app.workspace.revealLeaf(leaf);
        leaf.view.containerEl
          .querySelector<HTMLElement>(
            `.view-action[aria-label="${showPreview}"]`,
          )
          ?.click();
      },
      { path: template, showPreview: run.m.workbench_show_preview() },
    );
    await obRunUntil(
      run.vaultId,
      ({ page }, { path, label }) => {
        const trigger = Array.from(
          page.itemRow(page.workbench({ path }))?.querySelectorAll("button") ??
            [],
        ).find((button) => button.textContent.trim() === label);
        if (!trigger) return false;
        page.press(trigger, "Choose item in the item row");
        return true;
      },
      { path: template, label: run.m.workbench_choose_item() },
      { what: "the item row's Choose item" },
    );
    const chooserRows = (what: string, ready: (rows: string[]) => boolean) =>
      obRunUntil(
        run.vaultId,
        (_, { query }) => {
          const input =
            activeDocument.querySelector<HTMLInputElement>(".prompt input");
          if (!input) return null;
          if (input.value !== query) {
            input.value = query;
            input.dispatchEvent(new Event("input", { bubbles: true }));
            return null;
          }
          const rows = [
            ...activeDocument.querySelectorAll<HTMLElement>(
              ".prompt .suggestion-item",
            ),
          ];
          if (rows.some((row) => row.closest("[aria-busy]"))) return null;
          return rows.map((row) => row.textContent);
        },
        { query },
        { ready: (rows) => rows !== null && ready(rows), what },
      );
    await chooserRows(
      "the Workbench item chooser to show the missing search component in place of results",
      (rows) => rows.some((text) => text.includes(guidanceText)),
    );

    await installPack("none");
    await chooserRows(
      "the open Workbench item chooser to list the paper once the pack is back, with no keystroke",
      (rows) =>
        rows.some((text) => text.includes(CHINESE_TITLE_ITEM.title)) &&
        !rows.some((text) => text.includes(guidanceText)),
    );
    await libraryShows(
      "the open Library View to leave the missing search component once the pack is back, with no keystroke",
      (shown) => shown.prompt === null,
    );
    await pressPromptKey(run.vaultId, "Escape");
    await obRun(run.vaultId, async ({ app }) => {
      const leaf = app.workspace.getLeavesOfType("zotlit-library")[0]!;
      app.workspace.setActiveLeaf(leaf, { focus: true });
      await app.workspace.revealLeaf(leaf);
    });
    const { groupID } = LIBRARIES.find(
      ({ libraryID }) => libraryID === CHINESE_TITLE_ITEM.libraryID,
    )!;
    const paperRow =
      groupID === null
        ? CHINESE_TITLE_ITEM.key
        : `${CHINESE_TITLE_ITEM.key}g${groupID}`;
    expect(
      await libraryShows(
        "the Library View to list the paper that the search found with no keystroke",
        (shown) => shown.rows.includes(paperRow),
      ),
    ).toMatchObject({ prompt: null, text: null });
  }, 420_000);

  it("removes the downloaded Managed Binaries and the dismissed install offers on the first start after the update, one time, and leaves the researcher with the Resource Pack to install", async () => {
    await using cleanup = new AsyncDisposableStack();
    await keepRunPack(run.vaultId, { file: false });
    cleanup.defer(() =>
      restoreRunPack(run.vaultId, run.m.notice_resource_pack()),
    );
    cleanup.defer(() => removeDownloadedBinaries(run.vaultId));
    await obRun(
      run.vaultId,
      async ({ app }, { RESOURCE_PACK_ID }) => {
        delete app.plugins.manifests[RESOURCE_PACK_ID];
      },
      { RESOURCE_PACK_ID },
    );
    await seedDownloadedBinaries(run.vaultId);
    expect(await downloadedBinaries(run.vaultId)).toMatchObject({
      folders: ["chinese-segmenter", "pandoc-engine"],
      dismissed: [
        "zotlit-chinese-segmenter-declined",
        "zotlit-pandoc-engine-declined",
      ],
    });

    expect(await restartZotlit(run.vaultId, { asUpdated: true })).toBe(
      "removed",
    );

    expect(await downloadedBinaries(run.vaultId)).toEqual({
      folders: null,
      dismissed: [],
      cleaned: true,
    });
    expect(
      await obRunUntil(
        run.vaultId,
        async ({ zotlit }) => {
          const { itemLookup, pandocEngine } = zotlit.services;
          const state = itemLookup.state();
          return [
            state._tag === "ComponentMissing" ? state.cause.kind : state._tag,
            (await pandocEngine.runPromise(pandocEngine.binary.check)).kind,
          ];
        },
        undefined,
        {
          ready: ([search]) => search === "pack-absent",
          what: "the state of search to name the missing pack after the restart",
        },
      ),
    ).toEqual(["pack-absent", "pack-absent"]);
    await obRunUntil(
      run.vaultId,
      async ({ zotlit }, { searchTerm, title }) => {
        await zotlit.services.itemLookup.search(searchTerm);
        return [...document.querySelectorAll<HTMLElement>(".notice")]
          .map((notice) => notice.textContent)
          .filter((text) => text.includes(title))
          .map((text) =>
            text.slice(text.indexOf(title) + title.length).trimStart(),
          );
      },
      { searchTerm: "流域", title: run.m.notice_resource_pack() },
      {
        ready: (value) =>
          value.length === 1 &&
          value[0] ===
            run.m.settings_resource_pack_status_absent() +
              run.m.settings_resource_pack_open(),
        what: "a search to show the one notice that names the Resource Pack to install",
      },
    );

    await seedDownloadedBinaries(run.vaultId);
    expect(await restartZotlit(run.vaultId, { asUpdated: false })).toBe(
      "skipped",
    );

    expect(await downloadedBinaries(run.vaultId)).toEqual({
      folders: ["chinese-segmenter", "pandoc-engine"],
      dismissed: [
        "zotlit-chinese-segmenter-declined",
        "zotlit-pandoc-engine-declined",
      ],
      cleaned: true,
    });
  }, 300_000);

  it("writes the database worker's log records to the plugin's log file at the configured level", async () => {
    const workerDebugRecordsOfARefresh = async () => {
      await obRun(
        run.vaultId,
        async ({ app, zotlit, page: pageHelpers }) => {
          pageHelpers.scratch.zotlitE2ELogStart = (
            await app.vault.adapter.read(
              `${app.plugins.plugins.zotlit!.manifest.dir}/zotlit.log.jsonl`,
            )
          ).length;
          await zotlit.services.bridge.runPromise(
            zotlit.services.zoteroReads.refresh,
          );
        },
        undefined,
      );
      let count = "pending";
      await waitFor(async () => {
        count = await obRun(
          run.vaultId,
          async ({ app, page: pageHelpers }) => {
            const added = (
              await app.vault.adapter.read(
                `${app.plugins.plugins.zotlit!.manifest.dir}/zotlit.log.jsonl`,
              )
            )
              .slice(pageHelpers.scratch.zotlitE2ELogStart)
              .split("\n")
              .filter(Boolean)
              .map(function (line) {
                return pageHelpers.json<{
                  message: string;
                  level: string;
                  logger: string;
                }>(line);
              });
            if (
              !added.some(function (record) {
                return record.message === "Opened Zotero database";
              })
            )
              return "pending";
            return String(
              added.filter(function (record) {
                return (
                  record.level === "DEBUG" &&
                  /^zotlit\.(?:db|item-lookup|obsidian\.database)\./.test(
                    record.logger,
                  )
                );
              }).length,
            );
          },
          undefined,
        );
        return count !== "pending";
      });
      return count;
    };
    const previous = await obRun(
      run.vaultId,
      async ({ zotlit }) => {
        return {
          "log.level": zotlit.services.bridge.runSync(
            zotlit.services.settings.current,
          )["log.level"],
          "log.to-file": zotlit.services.bridge.runSync(
            zotlit.services.settings.current,
          )["log.to-file"],
        };
      },
      undefined,
    );
    try {
      await obRun(
        run.vaultId,
        async ({ zotlit }) => {
          zotlit.services.bridge.runSync(
            zotlit.services.settings.update({
              "log.level": "debug",
              "log.to-file": true,
            }),
          );
        },
        undefined,
      );
      await obRunUntil(
        run.vaultId,
        async ({ app }) => {
          return await app.vault.adapter.exists(
            `${app.plugins.plugins.zotlit!.manifest.dir}/zotlit.log.jsonl`,
          );
        },
        undefined,
        {
          what: "the zotlit.log.jsonl log file to exist in the plugin folder",
        },
      );
      expect(
        await waitFor(
          async () => Number(await workerDebugRecordsOfARefresh()) > 0,
          10,
        ),
      ).toBe(true);
      await obRun(
        run.vaultId,
        async ({ zotlit }) => {
          zotlit.services.bridge.runSync(
            zotlit.services.settings.update({ "log.level": "info" }),
          );
        },
        undefined,
      );
      expect(
        await waitFor(
          async () => (await workerDebugRecordsOfARefresh()) === "0",
          10,
        ),
      ).toBe(true);
    } finally {
      await obRun(
        run.vaultId,
        async ({ zotlit }, { previous }) => {
          zotlit.services.bridge.runSync(
            zotlit.services.settings.update(previous),
          );
        },
        { previous },
      );
    }
  }, 180_000);

  it("removes every ZotLit vault and metadata cache handler as ZotLit is disabled, while its database worker still closes", async () => {
    const survivors = await obRun(
      run.vaultId,
      async ({ app }) => {
        const listed = () =>
          [app.vault, app.metadataCache].flatMap((e) =>
            Object.entries(
              (
                e as typeof e & {
                  _?: Record<string, { fn: (...args: never[]) => unknown }[]>;
                }
              )._ ?? {},
            ).flatMap(([name, entries]) =>
              entries.map((entry) => [name, entry] as const),
            ),
          );
        try {
          await app.plugins.disablePlugin("zotlit");
          const before = new Set(listed().map(([, entry]) => entry));
          await app.plugins.enablePlugin("zotlit");
          const added = listed().filter(([, entry]) => !before.has(entry));
          if (added.length === 0) throw new Error("ZotLit added no handler");
          await app.plugins.disablePlugin("zotlit");
          const end = Temporal.Now.instant().epochMilliseconds + 1000;
          let left = added;
          while (true) {
            const now = new Set(listed().map(([, entry]) => entry));
            left = added.filter(([, entry]) => now.has(entry));
            if (
              left.length === 0 ||
              Temporal.Now.instant().epochMilliseconds > end
            )
              break;
            await new Promise((r) => setTimeout(r, 20));
          }
          return left.map(
            ([name, entry]) => `${name}: ${String(entry.fn).slice(0, 120)}`,
          );
        } finally {
          if (!app.plugins.plugins.zotlit)
            await app.plugins.enablePlugin("zotlit");
        }
      },
      undefined,
    );
    expect(survivors).toEqual([]);
  }, 120_000);
});
