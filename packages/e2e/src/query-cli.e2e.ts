import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

import { regex } from "@zotlit/config/regex";
import {
  PACKS,
  RESOURCE_PACK_ID,
} from "@zotlit/plugin-services/core/managed-binary/resource-pack.ts";
import { SEARCH_GUIDE_EXAMPLES } from "@zotlit/query-views/worker/item-query/search-guide.ts";
import {
  ANNOTATIONS,
  ATTACHMENTS,
  COLLECTIONS,
  ITEMS,
  LIBRARIES,
} from "@zotlit/scripts/fixture";
import { stringContaining } from "@zotlit/shared/__fixtures__/matchers";
import { CONTRACT_VERSION } from "@zotlit/shared/template-contract";

import { reachable } from "./e2e-run-fixture.ts";
import {
  BYTE_ORDER_MARK,
  annotationItem,
  attachmentAnnotations,
  e2eFixture,
  targetItem,
  workspaceRoot,
} from "./e2e-run-fixture.ts";
import { registerEndToEndRunHooks, run } from "./e2e-run-lifecycle.ts";
import {
  addMyLibraryItems,
  SYNTHETIC_CORPUS_SIZE,
  SYNTHETIC_MARKER,
  clickModalButton,
  expectedLibraryIDs,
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
import * as suite from "./e2e-run-suite-helpers.ts";
import { obRun } from "./obsidian-cli.ts";
import { obRunUntil } from "./obsidian-cli.ts";
import { cli, cliCommand, readUntil, waitFor } from "./obsidian-cli.ts";
import { checkPerformanceBudgets } from "./performance-mode.ts";
import { searchSettled } from "./query-search.ts";
import {
  damagePack,
  downloadedBinaries,
  failPackInstalls,
  packSize,
  pressPackNotice,
  pressSettingRowAction,
  removeDownloadedBinaries,
  restartZotlit,
  seedDownloadedBinaries,
  setPackVersion,
  settingRowShows,
  standInPackInstall,
  uninstallPack,
  zotlitFeaturesRun,
} from "./resource-pack.ts";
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

const PLANNED_EXCERPT_LINK = regex(
  "\\[\\[(?<path>(?<folder>.*?)zotlit-excerpt-[^\\]]+\\.webp)\\]\\]",
);

describe.skipIf(!reachable)("End-to-end Run", () => {
  registerEndToEndRunHooks();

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
    const draftPath = join(e2eFixture.root, "planned-image-profile.md");
    const readTemplateData = async () => {
      const answer = JSON.parse(
        await cli([
          `vault=${run.vaultId}`,
          "zotlit:template-data",
          "root=note",
          `note=${notePath}`,
          "full",
        ]),
      ) as { ok: boolean; zt?: { annotations: { key: string }[] } };
      expect(answer.ok, JSON.stringify(answer)).toBe(true);
      expect(answer.zt!.annotations.map(({ key }) => key)).toContain(image.key);
    };
    const imagePlace = async () => {
      const answer = JSON.parse(
        await cliCommand(run.vaultId, "zotlit:template-check", {
          args: {
            mode: "update",
            key: annotationItem.key,
            note: notePath,
            draft: draftPath,
            output: "body",
          },
        }),
      ) as { ok: boolean; outputs?: { body: string } };
      expect(answer.ok, JSON.stringify(answer)).toBe(true);
      const body = answer.outputs!.body;
      const place = PLANNED_EXCERPT_LINK.exec(body);
      expect(place, body).not.toBeNull();
      return place!.groups;
    };
    await using cleanup = new AsyncDisposableStack();
    await writeFile(
      draftPath,
      [
        "---",
        "id: PlannedImg01",
        "name: Planned image",
        "version: 1.0.0",
        `contract: ${CONTRACT_VERSION}`,
        "filename: '{{ zt.key }}'",
        "---",
        `{% managed %}{% for annotation in zt.annotations %}{% if annotation.key == "${image.key}" %}{{ annotation.imgLink }}{% endif %}{% endfor %}{% endmanaged %}`,
        "--- zotlit:annotation ---",
        "{{ zt.text }}",
      ].join("\n"),
    );
    cleanup.defer(() => rm(draftPath, { force: true }));
    const saved = await obRun(
      run.vaultId,
      async ({ app, zotlit }, { noteFolder, notePath, itemKey }) => {
        const settings = zotlit.services.bridge.runSync(
          zotlit.services.settings.current,
        );
        zotlit.services.bridge.runSync(
          zotlit.services.settings.update({
            "attachment.zotero-images": "copy",
            "attachment.folder-path": null,
          }),
        );
        await app.vault.createFolder(noteFolder);
        await app.vault.create(
          notePath,
          `---\nzotero-key: ${itemKey}\n---\n%%zt-managed%%\n%%/zt-managed%%\n`,
        );
        const newLinkFormat = app.vault.getConfig("newLinkFormat");
        app.vault.setConfig("newLinkFormat", "absolute");
        return {
          newLinkFormat,
          attachmentFolderPath: app.vault.getConfig("attachmentFolderPath"),
          zoteroImages: settings["attachment.zotero-images"],
          folderPath: settings["attachment.folder-path"],
        };
      },
      { noteFolder, notePath, itemKey: annotationItem.key },
    );
    cleanup.defer(() =>
      obRun(
        run.vaultId,
        async ({ app, zotlit }, { noteFolder, saved }) => {
          app.vault.setConfig(
            "attachmentFolderPath",
            saved.attachmentFolderPath,
          );
          app.vault.setConfig("newLinkFormat", saved.newLinkFormat);
          zotlit.services.bridge.runSync(
            zotlit.services.settings.update({
              "attachment.zotero-images": saved.zoteroImages,
              "attachment.folder-path": saved.folderPath,
            }),
          );
          for (const path of [noteFolder, "zotlit-probe-attachments"]) {
            const held = app.vault.getAbstractFileByPath(path);
            if (held) await app.vault.delete(held, true);
          }
        },
        { noteFolder, saved },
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
    for (const [setting, folder] of [
      ["zotlit-probe-attachments", "zotlit-probe-attachments/"],
      ["./zotlit-probe-attachments", `${noteFolder}/zotlit-probe-attachments/`],
      ["./", `${noteFolder}/`],
      ["/", ""],
    ] as const) {
      await obRun(
        run.vaultId,
        async ({ app }, { setting }) => {
          app.vault.setConfig("attachmentFolderPath", setting);
        },
        { setting },
      );
      const before = new Set(await vaultPaths());
      await readTemplateData();
      const planned = await imagePlace();
      const added = (await vaultPaths()).filter((held) => !before.has(held));
      await obRun(
        run.vaultId,
        async ({ app }, { folder, path }) => {
          const parent = folder.slice(0, -1);
          if (parent && !app.vault.getAbstractFileByPath(parent))
            await app.vault.createFolder(parent);
          await app.vault.createBinary(path, new ArrayBuffer(8));
        },
        planned,
      );
      const linked = await imagePlace();
      await obRun(
        run.vaultId,
        async ({ app }, { path }) => {
          await app.vault.delete(app.vault.getAbstractFileByPath(path)!);
        },
        planned,
      );
      expect({ setting, added, folder: planned.folder, linked }).toEqual({
        setting,
        added: [],
        folder,
        linked: planned,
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
    const inScope = (scope.available ?? []).map(({ selector }) => {
      const [scopedID] = expectedLibraryIDs([selector]);
      return LIBRARIES.find(({ libraryID }) => libraryID === scopedID)!;
    });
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
        return app.plugins.plugins.zotlit!.version;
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

  it("answers an invalid zotlit:query with the code, location, and hint, and reports syntax, unknown names and never-true warnings over items and annotations", async () => {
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
    {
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
        expectQueryDiagnostic(answer.diagnostic, {
          ...probe,
          severity: "error",
        });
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
    }
    {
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
        expectQueryDiagnostic(answer.diagnostic, {
          ...probe,
          severity: "error",
        });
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
    }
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
    const rebuild = await obRun(
      run.vaultId,
      async (
        { zotlit, page },
        { lastTitleQuery, lastItemID, annotationItemId },
      ) => {
        const lookup = zotlit.services.itemLookup;
        const has = function (
          hits: Awaited<ReturnType<typeof lookup.search>>,
          id: number,
        ) {
          return hits.some(function (hit) {
            return hit.item.itemID === id;
          });
        };
        let polls = 0;
        let staleMisses = 0;
        await page.until(
          "the last new item in the search index",
          async () => {
            if (has(await lookup.search(lastTitleQuery), lastItemID))
              return true;
            polls++;
            if (!has(await lookup.search("simple rules"), annotationItemId))
              staleMisses++;
            return false;
          },
          60000,
        );
        return { polls, staleMisses };
      },
      { lastTitleQuery, lastItemID, annotationItemId: annotationItem.itemID },
      { timeoutMs: 90000 },
    );
    const painted = await frames.read();
    const heapGrowth = (await rendererHeap(run.vaultId)) - heapBefore;
    console.info("Search index update, 10,000 new Items", {
      ...rebuild,
      ...painted,
      rendererHeapGrowthMB: Math.round(heapGrowth / 1e5) / 10,
    });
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
    const hits = await obRun(
      run.vaultId,
      async ({ zotlit }, { queries }) => {
        const lookup = zotlit.services.itemLookup;
        const out: Record<string, number> = {};
        for (const query of queries)
          out[query] = (await lookup.search(query)).length;
        return out;
      },
      { queries },
      { timeoutMs: 90000 },
    );
    console.info("Search index queries, 10,000 new Items", hits);
    for (const query of queries) expect(hits[query]).toBeGreaterThan(0);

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

  it("starts no feature while the Resource Pack is uninstalled or has another version, starts again after the one button of the gate, and repairs a damaged pack from its notice", async () => {
    await using cleanup = new AsyncDisposableStack();
    await suite.wideWindow(cleanup);
    await using _install = await standInPackInstall(run.vaultId, "core");
    const pack = PACKS.core.name;
    const size = packSize("core");
    const pinned = await obRun(
      run.vaultId,
      ({ app }, { RESOURCE_PACK_ID }) =>
        app.plugins.manifests[RESOURCE_PACK_ID]!.version,
      { RESOURCE_PACK_ID },
    );
    const findsWordInsideTitle = () =>
      obRunUntil(
        run.vaultId,
        async ({ zotlit }, { firstItemID }) => {
          const hits = await zotlit.services.itemLookup.search("流域");
          return hits.some(function (hit) {
            return hit.item.itemID === firstItemID;
          });
        },
        { firstItemID: CHINESE_TITLE_ITEM.itemID },
        { what: "the search to find a word inside the Chinese title" },
      );

    await uninstallPack(run.vaultId, "core");
    await zotlitFeaturesRun(run.vaultId, false);
    await obRunUntil(
      run.vaultId,
      ({ app }) => {
        app.vault.setConfig("settingsPopoutWindow", false);
        app.setting.open();
        return app.setting.openTabById("zotlit") !== null;
      },
      undefined,
      { what: "the settings tab of ZotLit behind the gate" },
    );
    await settingRowShows(run.vaultId, {
      rowName: pack,
      expected: run.m.settings_resource_pack_status_absent({ pack, size }),
      what: "the settings of ZotLit to ask for the missing pack",
    });
    await failPackInstalls(run.vaultId, true);
    await pressSettingRowAction(run.vaultId, {
      rowName: pack,
      actionLabel: run.m.settings_resource_pack_install(),
    });
    await settingRowShows(run.vaultId, {
      rowName: pack,
      expected: run.m.settings_resource_pack_status_install_failed({ pack }),
      what: "the settings of ZotLit to say that the install failed",
    });
    await zotlitFeaturesRun(run.vaultId, false);
    await failPackInstalls(run.vaultId, false);
    await pressSettingRowAction(run.vaultId, {
      rowName: pack,
      actionLabel: run.m.settings_resource_pack_try_again(),
    });
    await zotlitFeaturesRun(run.vaultId, true);
    await findsWordInsideTitle();

    const older = "0.0.1";
    await setPackVersion(run.vaultId, older);
    await zotlitFeaturesRun(run.vaultId, false);
    await pressPackNotice(run.vaultId, {
      text: run.m.settings_resource_pack_gate_older({
        plugin: "ZotLit",
        pack,
        pinned,
        installed: older,
        size,
      }),
      button: run.m.settings_resource_pack_update(),
    });
    await zotlitFeaturesRun(run.vaultId, true);
    await findsWordInsideTitle();

    await damagePack(
      run.vaultId,
      `search-tokenizer-${process.platform}-${process.arch}`,
    );
    await restartZotlit(run.vaultId, { asUpdated: false });
    await pressPackNotice(run.vaultId, {
      text: run.m.settings_resource_pack_status_damaged({ pack, size }),
      button: run.m.settings_resource_pack_reinstall(),
    });
    await findsWordInsideTitle();
  }, 420_000);

  it("removes the downloaded Managed Binaries and the dismissed install offers on the first start after the update, one time", async () => {
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(() => removeDownloadedBinaries(run.vaultId));
    const binaryFolders = ["chinese-segmenter", "pandoc-engine"];
    const foldersOfOtherVaults = (
      (await downloadedBinaries(run.vaultId)).folders ?? []
    ).filter((name) => !binaryFolders.includes(name));
    const foldersWithBinaries = [
      ...foldersOfOtherVaults,
      ...binaryFolders,
    ].sort();
    const foldersAfterRemoval =
      foldersOfOtherVaults.length > 0 ? foldersOfOtherVaults : null;
    await seedDownloadedBinaries(run.vaultId);
    expect(await downloadedBinaries(run.vaultId)).toMatchObject({
      folders: foldersWithBinaries,
      dismissed: [
        "zotlit-chinese-segmenter-declined",
        "zotlit-pandoc-engine-declined",
      ],
    });

    expect(await restartZotlit(run.vaultId, { asUpdated: true })).toBe(
      "removed",
    );

    expect(await downloadedBinaries(run.vaultId)).toEqual({
      folders: foldersAfterRemoval,
      dismissed: [],
      cleaned: true,
    });

    await seedDownloadedBinaries(run.vaultId);
    expect(await restartZotlit(run.vaultId, { asUpdated: false })).toBe(
      "skipped",
    );

    expect(await downloadedBinaries(run.vaultId)).toEqual({
      folders: foldersWithBinaries,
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
      async ({ app, page }) => {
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
          let left = added;
          await page
            .until(
              "the handlers of ZotLit to go after its disable",
              () => {
                const now = new Set(listed().map(([, entry]) => entry));
                left = added.filter(([, entry]) => now.has(entry));
                return left.length === 0;
              },
              1000,
            )
            .catch(() => false);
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
