import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  fetchItemFacets,
  getAnnotationsByKey,
  getAttachmentsByParents,
  getCollectionIDByKey,
  getIndexedItemIDsByCollection,
  getLibraries,
  getNoteItemIDsByLibrary,
  getSchemaVersions,
} from "@zotlit/db";
import { createClient } from "@zotlit/db/__fixtures__/client";
import {
  readLibraryCitekeys,
  readLibraryItemIDs,
  readLibraryItems,
} from "@zotlit/db/__fixtures__/library-reads";
import type { NodeDatabaseClient } from "@zotlit/db/client/node";
import { attachmentAbsPath, resolveAnnotCachePath } from "@zotlit/db/path";
import { isItemKey } from "@zotlit/zotero-types/keys";

import type { BuildOptions, FixtureLayout } from "./build.ts";
import {
  ANNOTATIONS,
  ATTACHMENTS,
  BUILD_TIMESTAMP,
  buildFixture,
  COLLECTIONS,
  DEMO_ITEMS,
  FIXTURE_LOCAL_API_SERVER_ID,
  FIXTURE_LOCAL_API_WRITE_KEY,
  getFixtureLayout,
  INSTALLED_STYLES,
  ITEMS,
  legacyTemplateFilename,
  legacyTemplateSource,
  LIBRARIES,
  LIBRARY_SCOPE_SETTING_KEY,
  NOTES,
  SCOPE_CASES,
  seededCitationKeyDrift,
  selectScopeCase,
  STRESS_GROUP_LIBRARY,
  UPGRADER_FRONTMATTER_FIELDS,
  UPGRADER_LEGACY_PARTIAL_NAME,
  UPGRADER_LEGACY_TEMPLATES,
} from "./build.ts";
import { PRISTINE_SCHEMA_VERSIONS } from "./pristine.ts";

import { getWorkspaceRoot } from "#package-roots";

let layout: FixtureLayout;
const fixture = new AsyncDisposableStack();
const ATTACHMENT_PARENT_IDS = [
  ...new Set(ATTACHMENTS.map(({ parentItemID }) => parentItemID)),
];
const ROUGIER_ANNOTATION_KEYS = [
  "TYY6Z6ZF",
  "4PE492KU",
  "HRK7BG32",
  "K3JRFLFQ",
  "PUPR5FG5",
  "Q8ZR4TDH",
  "C94NJNYG",
  "FDRFQ7C2",
] as const;

beforeAll(async () => {
  const scratch = join(await getWorkspaceRoot(import.meta.dirname), ".scratch");
  await mkdir(scratch, { recursive: true });
  layout = getFixtureLayout(await mkdtemp(join(scratch, "fixture-test-")));
  fixture.defer(() => rm(layout.root, { recursive: true, force: true }));
  await buildFixture(layout);
});

afterAll(() => fixture.disposeAsync());

function openClientAt(databasePath: string): NodeDatabaseClient & Disposable {
  const db = createClient(databasePath);
  return Object.assign(db, {
    [Symbol.dispose]: () => {
      db.sqlite.close();
    },
  });
}

function openClient(): NodeDatabaseClient & Disposable {
  return openClientAt(layout.databasePath);
}

const text = (fields: object, name: string) =>
  name in fields ? (Reflect.get(fields, name) as string | null) : null;

function indexedItems(db: NodeDatabaseClient, libraryID: number) {
  return readLibraryItems(db, libraryID).map(
    ({ fields, baseFields, ...item }) => ({
      ...item,
      itemType: fields.itemType,
      title: text(fields, "title"),
      citationKey: text(fields, "citationKey"),
      date: text(fields, "date"),
      publicationTitle: baseFields.publicationTitle,
    }),
  );
}

function indexedItemCount(db: NodeDatabaseClient): number {
  return getLibraries(db).reduce(
    (count, library) =>
      count + readLibraryItemIDs(db, library.libraryID).length,
    0,
  );
}

async function buildTemporaryFixture(
  prefix: string,
  options: BuildOptions,
): Promise<FixtureLayout> {
  const generatedLayout = getFixtureLayout(
    await mkdtemp(join(dirname(layout.root), prefix)),
  );
  fixture.defer(() =>
    rm(generatedLayout.root, { recursive: true, force: true }),
  );
  await buildFixture(generatedLayout, options);
  return generatedLayout;
}

function buildTemporaryStressFixture(
  prefix: string,
  stressItemCount: number,
): Promise<FixtureLayout> {
  return buildTemporaryFixture(prefix, { stressItemCount });
}

function readIndexedItemSemantics(fixtureLayout: FixtureLayout): string {
  using db = openClientAt(fixtureLayout.databasePath);
  const collectionItems = new Map(
    COLLECTIONS.map((collection) => [
      collection.collectionID,
      new Set(
        getIndexedItemIDsByCollection(db, {
          libraryID: collection.libraryID,
          collectionKey: collection.key,
        }),
      ),
    ]),
  );
  const items = getLibraries(db)
    .flatMap(({ libraryID }) => indexedItems(db, libraryID))
    .map((item) => ({
      ...item,
      tags: itemTags(db, item.itemID).map(({ tag, type }) => ({
        name: tag.name,
        type,
      })),
      collectionIDs: [...collectionItems]
        .filter(([, members]) => members.has(item.itemID))
        .map(([collectionID]) => collectionID),
    }));
  return JSON.stringify(items);
}

const itemTags = (db: NodeDatabaseClient, itemID: number) =>
  fetchItemFacets(db, [{ itemID }]).get(itemID)!.tags;

async function digest(path: string): Promise<string> {
  return createHash("sha256")
    .update(await readFile(path))
    .digest("hex");
}

function readSemantics(fixtureLayout: FixtureLayout): string {
  using sqlite = new DatabaseSync(fixtureLayout.databasePath, {
    readOnly: true,
  });
  const items = sqlite
    .prepare(
      `select i.itemID, i.libraryID, i.key, i.dateModified, v.value as citationKey
         from items i
         left join itemData d
           on d.itemID = i.itemID
          and d.fieldID = (select fieldID from fieldsCombined where fieldName = 'citationKey')
         left join itemDataValues v on v.valueID = d.valueID
        order by i.itemID`,
    )
    .all();
  using db = openClientAt(fixtureLayout.databasePath);
  const attachments = getAttachmentsByParents(db, ATTACHMENT_PARENT_IDS).map(
    ({ dateAdded, dateModified, ...attachment }) => ({
      ...attachment,
      path: attachment.linkMode === 2 ? "<host-native-path>" : attachment.path,
      dateAdded: dateAdded.epochMilliseconds,
      dateModified: dateModified.epochMilliseconds,
    }),
  );
  const annotations = getAnnotationsByKey(
    db,
    ANNOTATIONS.map(({ key }) => key),
    1,
  ).map(({ dateAdded, dateModified, ...annotation }) => ({
    ...annotation,
    dateAdded: dateAdded.epochMilliseconds,
    dateModified: dateModified.epochMilliseconds,
  }));
  return JSON.stringify({ items, attachments, annotations });
}

async function readAttachmentTree(
  fixtureLayout: FixtureLayout,
): Promise<readonly { key: string; sha256: string | null }[]> {
  using db = openClientAt(fixtureLayout.databasePath);
  return Promise.all(
    getAttachmentsByParents(db, ATTACHMENT_PARENT_IDS)
      .filter(({ linkMode }) => linkMode !== 3)
      .map(async (attachment) => {
        const path = attachmentAbsPath(attachment, {
          dataDir: fixtureLayout.dataDir,
          baseAttachmentPath: null,
        })!;
        const sha256 = await digest(path).catch(() => null);
        return { key: attachment.key, sha256 };
      }),
  );
}

describe("the generated Zotero database", () => {
  it("opens through ZotLit's database layer at the Zotero 11 schema versions", () => {
    using db = openClient();

    expect(getSchemaVersions(db)).toEqual({
      ...PRISTINE_SCHEMA_VERSIONS,
      supported: true,
    });
  });

  it("passes the integrity checks a real Zotero runs at startup", () => {
    using sqlite = new DatabaseSync(layout.databasePath, { readOnly: true });

    expect(sqlite.prepare("pragma integrity_check").all()).toEqual([
      { integrity_check: "ok" },
    ]);
    expect(sqlite.prepare("pragma foreign_key_check").all()).toEqual([]);
  });

  it("stores Notes in the HTML envelope written by Zotero 10", () => {
    using sqlite = new DatabaseSync(layout.databasePath, { readOnly: true });
    const notes = sqlite
      .prepare("select note from itemNotes order by itemID")
      .all() as { note: string }[];

    expect(notes).toHaveLength(NOTES.length);
    for (const { note } of notes) {
      expect(
        note.startsWith(
          '<div class="zotero-note znv1"><div data-schema-version="9">',
        ),
      ).toBe(true);
      expect(note.endsWith("\n</div></div>")).toBe(true);
    }
  });

  it("stores Attachment fields where Zotero reads them", () => {
    using sqlite = new DatabaseSync(layout.databasePath, { readOnly: true });
    const attachments = sqlite
      .prepare(
        `select i.key,
                a.path,
                a.charsetID,
                (select v.value
                   from itemData d
                   join itemDataValues v using (valueID)
                  where d.itemID = i.itemID
                    and d.fieldID = (select fieldID from fieldsCombined where fieldName = 'title')) as title,
                (select v.value
                   from itemData d
                   join itemDataValues v using (valueID)
                  where d.itemID = i.itemID
                    and d.fieldID = (select fieldID from fieldsCombined where fieldName = 'url')) as url
           from itemAttachments a
           join items i using (itemID)
          order by i.itemID`,
      )
      .all();

    expect(attachments).toEqual([
      {
        key: "PDFSTR22",
        path: "storage:sakimas-song.pdf",
        charsetID: null,
        title: "Sakima's Song PDF",
        url: null,
      },
      {
        key: "HTMLSNAP",
        path: "storage:sakimas-song.html",
        charsetID: 1,
        title: "Sakima's Song Snapshot",
        url: "https://www.storybookscanada.ca/stories/en/0315/",
      },
      {
        key: "PDFLINKD",
        path: join(layout.linkedFilesDir, "sakimas-song.pdf"),
        charsetID: null,
        title: "Sakima's Song Linked PDF",
        url: null,
      },
      {
        key: "LINKURL2",
        path: null,
        charsetID: null,
        title: "Sakima's Song Web Page",
        url: "https://www.storybookscanada.ca/stories/en/0315/",
      },
      {
        key: "MISSNG22",
        path: "storage:deliberately-missing.pdf",
        charsetID: null,
        title: "Deliberately Missing PDF",
        url: null,
      },
      {
        key: "IANPDF25",
        path: "storage:ioannidis-2005.pdf",
        charsetID: null,
        title: "Ioannidis 2005 PDF",
        url: null,
      },
      {
        key: "EPUBS222",
        path: null,
        charsetID: null,
        title: "Sakima's Song EPUB",
        url: "https://example.invalid/sakimas-song.epub",
      },
      {
        key: "RGRPDF24",
        path: join(layout.vaultDir, "attachments", "rougier-2014.pdf"),
        charsetID: null,
        title: "Rougier et al. 2014 PDF",
        url: null,
      },
      {
        key: "CNPDF26A",
        path: "storage:research-interfaces.pdf",
        charsetID: null,
        title: "Research interfaces conference paper",
        url: null,
      },
      {
        key: "CNPVLT26",
        path: join(layout.vaultDir, "attachments", "research-interfaces.pdf"),
        charsetID: null,
        title: "Research interfaces conference paper (linked copy)",
        url: null,
      },
      {
        key: "SNAP2345",
        path: "storage:snapshot.png",
        charsetID: null,
        title: "Live image excerpt snapshot",
        url: null,
      },
      {
        key: "SNAP3456",
        path: "storage:snapshot.png",
        charsetID: null,
        title: "Live ink excerpt snapshot",
        url: null,
      },
      {
        key: "FRZN2345",
        path: "storage:snapshot.png",
        charsetID: null,
        title: "Frozen excerpt snapshot",
        url: null,
      },
      {
        key: "EXTPDF25",
        path: join(layout.vaultDir, "attachments", "external-annotation.pdf"),
        charsetID: null,
        title: "External annotation PDF",
        url: null,
      },
      {
        key: "MISSLNK2",
        path: join(layout.linkedFilesDir, "missing-linked.pdf"),
        charsetID: null,
        title: "Missing linked PDF",
        url: null,
      },
      {
        key: "FRMXPDF2",
        path: join(layout.vaultDir, "attachments", "form-xobject.pdf"),
        charsetID: null,
        title: "Form XObject PDF",
        url: null,
      },
      {
        key: "DMRGRPDF",
        path: join(
          layout.vaultDir,
          "Papers",
          "Rougier et al. - 2014 - Ten Simple Rules for Better Figures.pdf",
        ),
        charsetID: null,
        title: "Full Text PDF",
        url: null,
      },
      {
        key: "DMIANPDF",
        path: join(
          layout.vaultDir,
          "Papers",
          "Ioannidis - 2005 - Why Most Published Research Findings Are False.pdf",
        ),
        charsetID: null,
        title: "Full Text PDF",
        url: null,
      },
    ]);
  });

  it("resolves every file-backed Attachment and preserves one deliberate miss", async () => {
    using db = openClient();
    const attachments = getAttachmentsByParents(db, [20]);

    expect(new Set(attachments.map(({ linkMode }) => linkMode))).toEqual(
      new Set([0, 1, 2, 3]),
    );

    const paths = new Map(
      attachments.map((attachment) => [
        attachment.key,
        attachmentAbsPath(attachment, {
          dataDir: layout.dataDir,
          baseAttachmentPath: null,
        }),
      ]),
    );
    expect(paths.get("LINKURL2")).toBeNull();
    expect(isAbsolute(paths.get("PDFLINKD")!)).toBe(true);
    expect(attachments.find(({ key }) => key === "PDFLINKD")?.path).toBe(
      join(layout.linkedFilesDir, "sakimas-song.pdf"),
    );
    expect(attachments.find(({ key }) => key === "LINKURL2")?.path).toBe(
      "https://www.storybookscanada.ca/stories/en/0315/",
    );

    const fileStates = await Promise.all(
      [...paths]
        .filter((entry): entry is [string, string] => entry[1] !== null)
        .map(async ([key, path]) => ({
          key,
          exists: await stat(path).then(
            () => true,
            () => false,
          ),
        })),
    );
    expect(fileStates).toEqual([
      { key: "PDFSTR22", exists: true },
      { key: "HTMLSNAP", exists: true },
      { key: "PDFLINKD", exists: true },
      { key: "MISSNG22", exists: false },
    ]);
  });

  it("targets the Development Vault during Paired Run preparation", async () => {
    const pairedLayout = getFixtureLayout(
      await mkdtemp(join(dirname(layout.root), "paired-vault-test-")),
    );
    fixture.defer(() =>
      rm(pairedLayout.root, { recursive: true, force: true }),
    );
    const developmentVault = join(
      dirname(pairedLayout.root),
      "development-vault",
    );

    await buildFixture(pairedLayout, {
      linkedAttachmentVaultDir: developmentVault,
    });

    using db = openClientAt(pairedLayout.databasePath);
    const attachment = getAttachmentsByParents(db, [46]).find(
      ({ key }) => key === "RGRPDF24",
    )!;
    const expectedPath = join(
      developmentVault,
      "attachments",
      "rougier-2014.pdf",
    );
    const note = await readFile(
      join(
        pairedLayout.vaultDir,
        "literatures",
        "rougierTenSimpleRules2014.md",
      ),
      "utf-8",
    );

    expect(attachment.path).toBe(expectedPath);
    expect(note).toContain(pathToFileURL(expectedPath).href);
    await expect(
      stat(join(pairedLayout.vaultDir, "attachments", "rougier-2014.pdf")),
    ).resolves.toBeDefined();
  });

  it("materializes Zotero's image and ink annotation cache", async () => {
    using db = openClient();
    const expectedHashes = new Map([
      [
        "FDRFQ7C2",
        "4e11544da1bbcea78a5e7fb52e64ef8cc9bf8b02bc8894f6e2d20caa6fb543d0",
      ],
      [
        "TYY6Z6ZF",
        "cec43cbc703d3e5f92ee58e44ea9b4f67fc0019cf16cd5ae1566ea70b14a6143",
      ],
      [
        "4PE492KU",
        "a49d8077da0ad4081d0a830d2bc334a7d33acb6f8d2cc7d05d03b4d11ea36a5f",
      ],
    ]);
    const annotations = getAnnotationsByKey(
      db,
      ROUGIER_ANNOTATION_KEYS,
      1,
    ).filter(({ key }) => expectedHashes.has(key));

    expect(annotations).toHaveLength(3);
    for (const annotation of annotations) {
      const path = resolveAnnotCachePath(annotation, {
        dataDir: layout.dataDir,
        groupID: annotation.groupID,
      })!;
      const png = await readFile(path);

      expect(png.subarray(1, 4).toString()).toBe("PNG");
      expect(createHash("sha256").update(png).digest("hex")).toBe(
        expectedHashes.get(annotation.key),
      );
    }
  });

  it("carries item, note, and collection keys Zotero itself could have generated", () => {
    const keys = [
      ...ITEMS.map((item) => item.key),
      ...NOTES.map((note) => note.key),
      ...ATTACHMENTS.map((attachment) => attachment.key),
      ...ANNOTATIONS.map((annotation) => annotation.key),
      ...COLLECTIONS.map((collection) => collection.key),
    ];

    expect(keys.filter((key) => !isItemKey(key))).toEqual([]);
  });

  it("stamps every clock-defaulted column from the Spec", () => {
    using sqlite = new DatabaseSync(layout.databasePath, { readOnly: true });
    const query = <T>(sql: string): T[] => sqlite.prepare(sql).all() as T[];

    const stamps = query<{ name: string }>(
      "select name from sqlite_master where type = 'table'",
    ).flatMap(({ name: table }) =>
      query<{ name: string; dflt_value: string | null }>(
        `pragma table_info("${table}")`,
      )
        .filter((column) => column.dflt_value === "CURRENT_TIMESTAMP")
        .flatMap((column) =>
          query<{ stamp: string }>(
            `select distinct "${column.name}" as stamp from "${table}"`,
          ).map(({ stamp }) => ({ column: `${table}.${column.name}`, stamp })),
        ),
    );
    const spec = new Set([
      BUILD_TIMESTAMP,
      ...ITEMS.map((item) => item.dateModified),
      ...ITEMS.map((item) => item.dateAdded ?? item.dateModified),
      ...NOTES.map((note) => note.dateModified),
      ...ATTACHMENTS.map((attachment) => attachment.dateModified),
      ...ANNOTATIONS.map((annotation) => annotation.dateAdded),
      ...ANNOTATIONS.map((annotation) => annotation.dateModified),
    ]);
    const offenders = stamps
      .filter(({ stamp }) => !spec.has(stamp))
      .map(({ column, stamp }) => `${column} = ${stamp}`);

    expect(offenders).toEqual([]);
    expect(stamps).not.toEqual([]);
  });

  it("rebuilds the same semantics and files at another host-native path", async () => {
    const before = readSemantics(layout);
    const filesBefore = await readAttachmentTree(layout);
    const comparisonLayout = getFixtureLayout(
      await mkdtemp(join(dirname(layout.root), "fixture-rebuild-")),
    );
    fixture.defer(() =>
      rm(comparisonLayout.root, { recursive: true, force: true }),
    );
    await buildFixture(comparisonLayout);

    expect(readSemantics(comparisonLayout)).toBe(before);
    expect(await readAttachmentTree(comparisonLayout)).toEqual(filesBefore);

    using firstDb = openClientAt(layout.databasePath);
    using secondDb = openClientAt(comparisonLayout.databasePath);
    const linkedPath = (db: NodeDatabaseClient): string | null =>
      getAttachmentsByParents(db, [20]).find(({ linkMode }) => linkMode === 2)!
        .path;
    expect(linkedPath(firstDb)).not.toBe(linkedPath(secondDb));
  });

  it("rebuilds one layout byte for byte", async () => {
    const before = readSemantics(layout);
    const bytes = await digest(layout.databasePath);
    await buildFixture(layout);

    expect(readSemantics(layout)).toBe(before);
    expect(await digest(layout.databasePath)).toBe(bytes);
  });
});

describe("the seeded Citation Keys", () => {
  it("resolves every declared key the way the Spec fixes it", () => {
    expect(seededCitationKeyDrift(ITEMS)).toEqual([]);
  });

  it("reports a declared ambiguous key that one Item alone holds", () => {
    expect(
      seededCitationKeyDrift(
        ITEMS.filter(
          ({ key, libraryID }) => !(key === "GGGG7777" && libraryID === 3),
        ),
      ),
    ).toEqual([
      'seeded Citation Key "duplicateAcross2019" resolves as unique, the Spec declares ambiguous',
    ]);
  });
});

describe("a Stress Build", () => {
  it("adds the requested number of discoverable Items", async () => {
    const stressLayout = await buildTemporaryStressFixture(
      "fixture-stress-",
      32,
    );

    using db = openClientAt(stressLayout.databasePath);
    expect(indexedItemCount(db)).toBe(ITEMS.length + 32);
  });

  it("preserves Fixture invariants and generates deterministic rich content", async () => {
    const stressLayout = await buildTemporaryStressFixture(
      "fixture-stress-content-",
      64,
    );
    const comparisonLayout = await buildTemporaryStressFixture(
      "fixture-stress-comparison-",
      64,
    );

    expect(readIndexedItemSemantics(comparisonLayout)).toBe(
      readIndexedItemSemantics(stressLayout),
    );

    using db = openClientAt(stressLayout.databasePath);
    const synthetic = indexedItems(db, 1).find(
      ({ key }) => key === "SZELVUFC",
    )!;
    expect(synthetic).toMatchObject({
      citationKey: "stress0000001",
      title: "Synthetic stress item 1",
      creators: [
        {
          firstName: "Stress",
          lastName: "Author 1",
          fieldMode: 0,
        },
      ],
    });
    expect(
      itemTags(db, synthetic.itemID).map(({ tag, type }) => ({
        name: tag.name,
        type,
      })),
    ).toEqual([
      { name: "stress-bucket-0", type: 1 },
      { name: "stress-build", type: 0 },
    ]);

    const citekeyCount = getLibraries(db).reduce(
      (count, library) =>
        count + readLibraryCitekeys(db, library.libraryID).length,
      0,
    );
    expect(citekeyCount).toBe(
      ITEMS.filter(({ citationKey }) => citationKey !== null).length + 64,
    );
    expect(
      readLibraryCitekeys(db, 1).filter(
        ({ citekey }) => citekey === "duplicateWithin2020",
      ),
    ).toHaveLength(2);
    expect(
      readLibraryCitekeys(db, 3).filter(
        ({ citekey }) => citekey === "duplicateAcross2019",
      ),
    ).toHaveLength(1);
    expect(getLibraries(db).map(({ libraryID }) => libraryID)).toEqual([
      1, 2, 3, 4,
    ]);
    expect(
      [1, 2, 3, 4].map(
        (libraryID) => getNoteItemIDsByLibrary(db, libraryID).length,
      ),
    ).toEqual([4, 1, 1, 1]);
    expect(
      [1, 2, 3].map((libraryID) =>
        getCollectionIDByKey(db, {
          libraryID,
          collectionKey: "SHAREDCL",
        }),
      ),
    ).toEqual([1, 2, 3]);
    expect(
      [1, 2].map(
        (libraryID) =>
          indexedItems(db, libraryID).find(({ key }) => key === "AAAAAAAA")!
            .key,
      ),
    ).toEqual(["AAAAAAAA", "AAAAAAAA"]);

    for (const scopeCase of SCOPE_CASES) {
      await selectScopeCase(stressLayout, scopeCase.id);
      const data = JSON.parse(
        await readFile(stressLayout.pluginDataPath, "utf-8"),
      ) as Record<string, unknown>;
      expect(data[LIBRARY_SCOPE_SETTING_KEY]).toEqual(scopeCase.scope);
    }
  });
});

function synthetic(db: NodeDatabaseClient, libraryID = 1) {
  return indexedItems(db, libraryID).filter(({ citationKey }) =>
    citationKey?.startsWith("stress"),
  );
}

describe("a one-Library Stress Build", () => {
  const SPEC_ITEMS = ITEMS.filter(({ libraryID }) => libraryID === 1).length;
  const LIBRARY_ITEMS = SPEC_ITEMS + 2_000;
  let libraryLayout: FixtureLayout;

  beforeAll(async () => {
    libraryLayout = await buildTemporaryLibraryStressFixture(
      "fixture-stress-library-",
      LIBRARY_ITEMS,
    );
  });

  function buildTemporaryLibraryStressFixture(
    prefix: string,
    stressLibraryItemCount: number,
  ): Promise<FixtureLayout> {
    return buildTemporaryFixture(prefix, { stressLibraryItemCount });
  }

  it("holds exactly the requested Item count in My Library and leaves the group Libraries as specified", () => {
    using db = openClientAt(libraryLayout.databasePath);
    expect(readLibraryItemIDs(db, 1)).toHaveLength(LIBRARY_ITEMS);
    for (const libraryID of [2, 3, 4]) {
      expect(readLibraryItemIDs(db, libraryID)).toHaveLength(
        ITEMS.filter((item) => item.libraryID === libraryID).length,
      );
    }
  });

  it("generates the same content from its fixed seed", async () => {
    const comparisonLayout = await buildTemporaryLibraryStressFixture(
      "fixture-stress-library-comparison-",
      LIBRARY_ITEMS,
    );
    expect(readIndexedItemSemantics(comparisonLayout)).toBe(
      readIndexedItemSemantics(libraryLayout),
    );
  });

  it("rejects a count below the Fixture Spec Items of My Library", async () => {
    await expect(
      buildTemporaryLibraryStressFixture(
        "fixture-stress-library-small-",
        SPEC_ITEMS - 1,
      ),
    ).rejects.toThrow(`at least ${SPEC_ITEMS},`);
  });

  it("rejects a build that also asks for the additive corpus", async () => {
    await expect(
      buildFixture(getFixtureLayout(join(dirname(layout.root), "unused")), {
        stressItemCount: 10,
        stressLibraryItemCount: 10_000,
      }),
    ).rejects.toThrow(/one Stress Build/);
  });

  it("rejects the demo vault case, which keeps none of the Stress Build Items", async () => {
    await expect(
      buildFixture(getFixtureLayout(join(dirname(layout.root), "unused")), {
        vaultCase: "demo",
        stressLibraryItemCount: 10_000,
      }),
    ).rejects.toThrow(
      'the "demo" vault case holds only its own Items: build the Stress Build of My Library with another vault case',
    );
  });
});

describe("a two-Library Stress Build", () => {
  const GROUP_LIBRARY_ID = STRESS_GROUP_LIBRARY.libraryID;
  const itemsOf = (libraryID: number) =>
    ITEMS.filter((item) => item.libraryID === libraryID).length;
  const LIBRARY_ITEMS = itemsOf(1) + 2_000;
  const GROUP_LIBRARY_ITEMS = itemsOf(GROUP_LIBRARY_ID) + 1_000;
  let bothLayout: FixtureLayout;

  beforeAll(async () => {
    bothLayout = await buildTemporaryFixture("fixture-stress-two-", {
      stressLibraryItemCount: LIBRARY_ITEMS,
      stressGroupLibraryItemCount: GROUP_LIBRARY_ITEMS,
    });
  }, 60_000);

  it("holds exactly the requested Item counts in My Library and in the group Library, and leaves the other Libraries as specified", () => {
    using db = openClientAt(bothLayout.databasePath);
    expect(readLibraryItemIDs(db, 1)).toHaveLength(LIBRARY_ITEMS);
    expect(readLibraryItemIDs(db, GROUP_LIBRARY_ID)).toHaveLength(
      GROUP_LIBRARY_ITEMS,
    );
    const others = LIBRARIES.map(({ libraryID }) => libraryID).filter(
      (libraryID) => libraryID !== 1 && libraryID !== GROUP_LIBRARY_ID,
    );
    expect(others).toHaveLength(2);
    for (const libraryID of others) {
      expect(readLibraryItemIDs(db, libraryID)).toHaveLength(
        itemsOf(libraryID),
      );
    }
  });

  it("gives the two Libraries different Zotero Keys and Citation Keys", () => {
    using db = openClientAt(bothLayout.databasePath);
    const personal = synthetic(db, 1);
    const group = synthetic(db, GROUP_LIBRARY_ID);
    const shared = <T>(a: readonly T[], b: readonly T[]) =>
      a.filter((value) => new Set(b).has(value));
    expect(
      shared(
        personal.map(({ key }) => key),
        group.map(({ key }) => key),
      ),
    ).toEqual([]);
    expect(
      shared(
        personal.map(({ citationKey }) => citationKey),
        group.map(({ citationKey }) => citationKey),
      ),
    ).toEqual([]);
  });

  it("rejects a count below the Fixture Spec Items of the group Library", async () => {
    await expect(
      buildTemporaryFixture("fixture-stress-two-small-", {
        stressLibraryItemCount: LIBRARY_ITEMS,
        stressGroupLibraryItemCount: itemsOf(GROUP_LIBRARY_ID) - 1,
      }),
    ).rejects.toThrow(`at least ${itemsOf(GROUP_LIBRARY_ID)},`);
  });

  it("rejects an Item count above the distance of the two seeds, which keeps the Zotero Keys of the Libraries apart", async () => {
    const unused = getFixtureLayout(join(dirname(layout.root), "unused"));
    await expect(
      buildFixture(unused, { stressLibraryItemCount: 0x1000_0001 }),
    ).rejects.toThrow("at most 268435456, got 268435457");
    await expect(
      buildFixture(unused, {
        stressLibraryItemCount: LIBRARY_ITEMS,
        stressGroupLibraryItemCount: 0x1000_0001,
      }),
    ).rejects.toThrow("at most 268435456, got 268435457");
  });

  it("rejects a group Library count without a My Library count", async () => {
    await expect(
      buildFixture(getFixtureLayout(join(dirname(layout.root), "unused")), {
        stressGroupLibraryItemCount: 10_000,
      }),
    ).rejects.toThrow(
      "a Stress Build fills the group Library together with My Library: give both Item counts",
    );
  });
});

describe("the generated Obsidian vault", () => {
  it("resolves every generated Literature Note through the database", async () => {
    const items = ITEMS.filter(
      (item) =>
        item.libraryID === 1 &&
        !DEMO_ITEMS.includes(item) &&
        item.literatureNotePage === undefined,
    );
    expect(await readdir(join(layout.vaultDir, "literatures"))).toEqual(
      items
        .filter(
          ({ literatureNoteProfile }) => literatureNoteProfile === undefined,
        )
        .map(({ key, literatureNoteName }) => `${literatureNoteName ?? key}.md`)
        .sort(),
    );

    using db = openClient();
    const indexedKeys = new Set(indexedItems(db, 1).map(({ key }) => key));
    const citationKeys = new Map(
      readLibraryCitekeys(db, 1).map(({ itemID, citekey }) => [
        itemID,
        citekey,
      ]),
    );

    for (const item of items) {
      const note = await readFile(
        join(
          layout.vaultDir,
          item.literatureNoteProfile === undefined ? "literatures" : "books",
          `${item.literatureNoteName ?? item.key}.md`,
        ),
        "utf-8",
      );

      expect(indexedKeys.has(item.key)).toBe(true);
      expect(note).toContain(`zotero-key: ${item.key}`);
      expect(citationKeys.get(item.itemID) ?? null).toBe(item.citationKey);
      expect(note.includes("\ncitekey:")).toBe(item.citationKey !== null);
    }
  });

  it("installs the bundled CSL styles a Paired Zotero would unpack", async () => {
    const stylesDir = join(layout.dataDir, "styles");
    const names = await readdir(stylesDir);

    expect(names).toContain("chicago-author-date.csl");
    expect(
      names.filter((name) => name.endsWith(".csl")).length,
    ).toBeGreaterThan(1);
    expect(
      await readFile(join(stylesDir, "chicago-author-date.csl"), "utf-8"),
    ).toContain("<id>http://www.zotero.org/styles/chicago-author-date</id>");
  });

  it("installs the Fixture Spec's user-installed styles beside the bundled set", async () => {
    const stylesDir = join(layout.dataDir, "styles");
    const names = await readdir(stylesDir);

    for (const style of INSTALLED_STYLES) {
      const file = basename(style.url);
      expect(names).toContain(file);
      const xml = await readFile(join(stylesDir, file), "utf-8");
      expect(xml).toContain(`<id>${style.id}</id>`);
      expect(xml).toContain(`<title>${style.title}</title>`);
    }
  });

  it("keeps Zotero's Local API shut without the opt-in", async () => {
    const prefs = await readFile(join(layout.profileDir, "prefs.js"), "utf-8");

    expect(prefs).not.toContain("httpServer.localAPI.enabled");
  });

  it("opens Zotero's Local API on the given port where the build opts in", async () => {
    const apiLayout = getFixtureLayout(
      await mkdtemp(join(dirname(layout.root), "fixture-test-local-api-")),
    );
    fixture.defer(() => rm(apiLayout.root, { recursive: true, force: true }));
    await buildFixture(apiLayout, {
      localApi: true,
      zoteroHttpPort: 54_323,
      grantLocalApiWrites: true,
    });

    const prefs = await readFile(
      join(apiLayout.profileDir, "prefs.js"),
      "utf-8",
    );

    expect(prefs).toContain(
      'user_pref("extensions.zotero.httpServer.localAPI.enabled", true);',
    );
    expect(prefs).toContain(
      'user_pref("extensions.zotero.httpServer.port", 54323);',
    );

    using db = new DatabaseSync(apiLayout.databasePath);
    expect(
      db
        .prepare(
          "select value from settings where setting = 'localAPI' and key = 'serverID'",
        )
        .get()?.value,
    ).toBe(FIXTURE_LOCAL_API_SERVER_ID);
    expect(
      JSON.parse(
        await readFile(
          join(apiLayout.profileDir, "localAPIKeys.json"),
          "utf-8",
        ),
      ),
    ).toMatchObject({
      keys: [
        {
          key: FIXTURE_LOCAL_API_WRITE_KEY,
          appName: "ZotLit Fixture",
          remember: true,
        },
      ],
    });
  });

  it("keeps the shipped network-port defaults without port overrides", async () => {
    const prefs = await readFile(join(layout.profileDir, "prefs.js"), "utf-8");
    const data = JSON.parse(
      await readFile(layout.pluginDataPath, "utf-8"),
    ) as Record<string, unknown>;

    expect(prefs).not.toContain("extensions.zotlit.notify-url");
    expect(prefs).not.toContain('extensions.zotlit.notify"');
    expect(prefs).not.toContain("extensions.zotero.httpServer.port");
    expect(data).not.toHaveProperty("server.port");
  });

  it("points the vault and the Companion at one given Live Updates port", async () => {
    const portedLayout = getFixtureLayout(
      await mkdtemp(join(dirname(layout.root), "fixture-test-port-")),
    );
    fixture.defer(() =>
      rm(portedLayout.root, { recursive: true, force: true }),
    );
    await buildFixture(portedLayout, {
      liveUpdatePort: 54_321,
      zoteroHttpPort: 54_322,
    });

    const prefs = await readFile(
      join(portedLayout.profileDir, "prefs.js"),
      "utf-8",
    );
    const data = JSON.parse(
      await readFile(portedLayout.pluginDataPath, "utf-8"),
    ) as Record<string, unknown>;

    expect(data["server.port"]).toBe(54_321);
    expect(data["server.enabled"]).toBe(true);
    expect(prefs).toContain('user_pref("extensions.zotlit.notify", true);');
    expect(prefs).toContain(
      'user_pref("extensions.zotlit.notify-url", "http://127.0.0.1:54321");',
    );
    expect(prefs).toContain(
      'user_pref("extensions.zotero.httpServer.port", 54322);',
    );
  });

  it("keeps the generated settings over a bundle folder's own data.json", async () => {
    const bundleDir = await mkdtemp(join(dirname(layout.root), "bundle-"));
    fixture.defer(() => rm(bundleDir, { recursive: true, force: true }));
    await writeFile(join(bundleDir, "main.js"), "// stale bundle\n");
    await writeFile(
      join(bundleDir, "data.json"),
      JSON.stringify({ __VERSION__: 9, "server.port": 9091, stale: true }),
    );
    const bundledLayout = getFixtureLayout(
      await mkdtemp(join(dirname(layout.root), "fixture-test-bundle-")),
    );
    fixture.defer(() =>
      rm(bundledLayout.root, { recursive: true, force: true }),
    );

    await buildFixture(bundledLayout, {
      plugins: [{ id: "zotlit", bundleDir }],
      liveUpdatePort: 54_322,
    });

    const data = JSON.parse(
      await readFile(bundledLayout.pluginDataPath, "utf-8"),
    ) as Record<string, unknown>;
    expect(data["server.port"]).toBe(54_322);
    expect(data).not.toHaveProperty("stale");
    await expect(
      readFile(join(bundledLayout.pluginDir, "main.js"), "utf-8"),
    ).resolves.toBe("// stale bundle\n");
  });

  async function buildWithPlugins(ids: readonly string[]) {
    const pluginLayout = getFixtureLayout(
      await mkdtemp(join(dirname(layout.root), "fixture-test-plugins-")),
    );
    fixture.defer(() =>
      rm(pluginLayout.root, { recursive: true, force: true }),
    );
    const plugins = [];
    for (const id of ids) {
      const bundleDir = await mkdtemp(join(dirname(layout.root), "bundle-"));
      fixture.defer(() => rm(bundleDir, { recursive: true, force: true }));
      await writeFile(join(bundleDir, "main.js"), `// ${id} bundle\n`);
      plugins.push({ id, bundleDir });
    }
    await buildFixture(pluginLayout, { plugins });
    const configDir = join(pluginLayout.vaultDir, ".obsidian");
    const workspace = JSON.parse(
      await readFile(join(configDir, "workspace.json"), "utf-8"),
    ) as {
      right: { children: { children: { state: { type: string } }[] }[] };
    };
    return {
      configDir,
      enabled: JSON.parse(
        await readFile(join(configDir, "community-plugins.json"), "utf-8"),
      ) as unknown,
      rightLeaves: workspace.right.children[0]!.children.map(
        (leaf) => leaf.state.type,
      ),
    };
  }

  it("installs each listed plugin and enables the list in its order", async () => {
    const { configDir, enabled, rightLeaves } = await buildWithPlugins([
      "zotlit-reader",
      "zotlit",
    ]);

    expect(enabled).toEqual(["hot-reload", "zotlit-reader", "zotlit"]);
    for (const id of ["zotlit-reader", "zotlit"]) {
      await expect(
        readFile(join(configDir, "plugins", id, "main.js"), "utf-8"),
      ).resolves.toBe(`// ${id} bundle\n`);
    }
    expect(rightLeaves).toEqual([
      "zotero-annotation-view",
      "zotlit-references",
      "zotlit-cited-by",
      "backlink",
      "outgoing-link",
    ]);
  });

  it("saves a Library Scope the plugin can load", async () => {
    const data = JSON.parse(
      await readFile(layout.pluginDataPath, "utf-8"),
    ) as Record<string, unknown>;

    expect(data.__VERSION__).toBe(11);
    expect(data["note.default-profile"]).toEqual({
      bindings: {
        "note.literature-folder": "literatures",
        "citation.references-style": null,
        "note.import-folder": "zotero_notes",
        "note.import-colored-highlights": false,
        "note.import-annotations-as-template": false,
      },
    });
    expect(data[LIBRARY_SCOPE_SETTING_KEY]).toEqual({ mode: "all" });
  });

  it("saves the Fixture's document-backed Literature Note Profile", async () => {
    const data = JSON.parse(
      await readFile(layout.pluginDataPath, "utf-8"),
    ) as Record<string, unknown>;

    expect(data).not.toHaveProperty("note.profiles");
    const source = await readFile(
      join(layout.vaultDir, "templates", "zotlit-profile.books.md"),
      "utf-8",
    );
    expect(source).toContain("id: V1StGXR8Z5jd");
    expect(source).toContain("name: Books");
    expect(source).toContain(`match: 'itemType == "book"'`);
    expect(source).toContain("folder: books");
    expect(source).toContain(
      "citationStyle: http://www.zotero.org/styles/chinese-gb7714-1987-numeric",
    );
  });
});

describe("a Vault Case", () => {
  async function buildVaultCase(
    vaultCase: string,
    options: Pick<BuildOptions, "upgraderFields"> = {},
  ): Promise<FixtureLayout> {
    const caseLayout = getFixtureLayout(
      await mkdtemp(join(dirname(layout.root), `fixture-test-${vaultCase}-`)),
    );
    fixture.defer(() => rm(caseLayout.root, { recursive: true, force: true }));
    const bundleDir = await mkdtemp(join(dirname(layout.root), "bundle-"));
    fixture.defer(() => rm(bundleDir, { recursive: true, force: true }));
    await writeFile(join(bundleDir, "main.js"), "// stale bundle\n");
    await writeFile(
      join(bundleDir, "data.json"),
      JSON.stringify({ __VERSION__: 10, stale: true }),
    );
    await buildFixture(caseLayout, {
      ...options,
      vaultCase,
      plugins: [{ id: "zotlit", bundleDir }],
    });
    return caseLayout;
  }

  it("builds the demo as a complete scholarly scenario with capture defaults", async () => {
    const demo = await buildVaultCase("demo");
    using sqlite = new DatabaseSync(demo.databasePath, { readOnly: true });
    expect(
      sqlite
        .prepare(`select key from items where itemTypeID not in
      (select itemTypeID from itemTypes where typeName in ('note','attachment','annotation')) order by key`)
        .all()
        .map(({ key }) => key),
    ).toEqual(DEMO_ITEMS.map(({ key }) => key).sort());
    expect(sqlite.prepare("pragma foreign_key_check").all()).toEqual([]);
    expect(
      sqlite.prepare("select collectionID from collections").all(),
    ).toEqual([]);
    expect(sqlite.prepare("select libraryID from groups").all()).toEqual([]);
    expect(await readFile(join(demo.profileDir, "prefs.js"), "utf8")).toContain(
      'user_pref("intl.locale.requested", "en-US");',
    );
    expect(
      JSON.parse(
        await readFile(
          join(demo.vaultDir, ".obsidian/core-plugins.json"),
          "utf8",
        ),
      ),
    ).toHaveProperty("sync", false);
  });

  it("leaves a fresh vault with ZotLit enabled and nothing else", async () => {
    const fresh = await buildVaultCase("fresh");

    expect(await readdir(fresh.vaultDir)).toEqual([".obsidian", "attachments"]);
    expect(
      JSON.parse(
        await readFile(
          join(fresh.vaultDir, ".obsidian", "community-plugins.json"),
          "utf-8",
        ),
      ),
    ).toEqual(["hot-reload", "zotlit"]);
    await expect(
      readFile(join(fresh.pluginDir, "main.js"), "utf-8"),
    ).resolves.toBe("// stale bundle\n");
    await expect(stat(fresh.pluginDataPath)).rejects.toThrow("ENOENT");
  });

  it("refuses a fresh vault with a saved Library Scope", async () => {
    const caseLayout = getFixtureLayout(
      await mkdtemp(join(dirname(layout.root), "fixture-test-fresh-scope-")),
    );
    fixture.defer(() => rm(caseLayout.root, { recursive: true, force: true }));

    await expect(
      buildFixture(caseLayout, { vaultCase: "fresh", scopeCase: "partial" }),
    ).rejects.toThrow('cannot save the "partial" Scope Case');
  });

  it("writes the v2.1 settings shape into an upgrader vault", async () => {
    const upgrader = await buildVaultCase("upgrader");
    const data = JSON.parse(
      await readFile(upgrader.pluginDataPath, "utf-8"),
    ) as Record<string, unknown>;

    expect(data).toEqual({
      __VERSION__: 9,
      "note.literature-folder": "literatures",
      "note.import-folder": "zotero_notes",
      "note.frontmatter-fields": UPGRADER_FRONTMATTER_FIELDS,
      "release.previous-version": "2.1.0",
      "server.enabled": true,
      [LIBRARY_SCOPE_SETTING_KEY]: { mode: "all" },
    });
    expect(UPGRADER_FRONTMATTER_FIELDS.map((field) => field.key)).toEqual([
      "title",
      "related",
      "collections",
      "citekey",
      "year",
    ]);
  });

  it("ejects every Legacy Template File with its visible edit, and no Profile document", async () => {
    const upgrader = await buildVaultCase("upgrader");
    const templates = join(upgrader.vaultDir, "templates");

    expect((await readdir(templates)).sort()).toEqual(
      [
        "zotlit-annotation.liquid.md",
        "zotlit-content.liquid.md",
        "zotlit-filename.liquid.md",
        "zotlit-note.liquid.md",
        "zotlit-cite.liquid.md",
        "zotlit-cite2.eta.md",
        `zotlit-${UPGRADER_LEGACY_PARTIAL_NAME}.liquid.md`,
      ].sort(),
    );
    for (const template of UPGRADER_LEGACY_TEMPLATES) {
      const source = await readFile(
        join(templates, legacyTemplateFilename(template)),
        "utf-8",
      );
      expect(source).toBe(await legacyTemplateSource(template));
      expect(source).toContain(template.replace);
    }
    expect(
      (await readdir(join(upgrader.vaultDir, "literatures"))).sort(),
    ).toEqual(
      [
        ...(await readdir(join(layout.vaultDir, "literatures"))),
        "books-duplicateWithin2020.md",
      ].sort(),
    );
    expect(await readdir(upgrader.vaultDir)).not.toContain("books");
  });

  it("fails when a shipped slot default drifts away from its edit", async () => {
    await expect(
      legacyTemplateSource({
        name: "note",
        language: "liquid",
        find: "text the default note template never held",
        replace: "",
      }),
    ).rejects.toThrow("update the Fixture Spec");
  });

  it("fails when a shipped citation branch drifts away from its edit", async () => {
    await expect(
      legacyTemplateSource({
        name: "cite",
        language: "liquid",
        find: "text the default cite branch never held",
        replace: "",
      }),
    ).rejects.toThrow("update the Fixture Spec");
  });
});
