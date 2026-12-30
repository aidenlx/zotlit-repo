import Ajv2020 from "ajv/dist/2020";
import type { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

import { CONTRACT_VERSION } from "@zotlit/db";
import { createFixtureSchema } from "@zotlit/db-testing";
import { createClient } from "@zotlit/db/__fixtures__/client";
import annotationSchema from "@zotlit/db/contract/annotation.schema.json";
import filenameSchema from "@zotlit/db/contract/filename.schema.json";
import fullContract from "@zotlit/db/contract/ir.json" with { type: "json" };
import runtimeContract from "@zotlit/db/contract/ir.runtime.json" with { type: "json" };
import noteSchema from "@zotlit/db/contract/note.schema.json";
import { planItemFilter, queryItemFrom } from "@zotlit/item-query";
import { anyOf, arrayContaining } from "@zotlit/shared/__fixtures__/matchers";
import zoteroSchema from "@zotlit/zotero-data/zotero-schema/schema.json" with { type: "json" };

import { MARKER_KEYS } from "./allowlist.ts";
import { exportItemSnapshot } from "./export.ts";

import { snapshotRevision } from "#desktop/snapshot-revision.ts";

function guardContract<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  return new Proxy(value, {
    get(target, key, receiver) {
      if (key === "description" || key === "examples")
        throw new Error(`The snapshot read template documentation: ${key}`);
      return guardContract(Reflect.get(target, key, receiver) as unknown);
    },
  });
}

const CONTRACT_FIELD_ALIASES = ["abstract", "containerTitle", "citekey"];

const ZOTERO_FIELD_NAMES = new Map(
  zoteroSchema.itemTypes.map(({ itemType, fields }) => [
    itemType,
    new Set([
      ...fields.flatMap((field) =>
        "baseField" in field ? [field.field, field.baseField] : [field.field],
      ),
      ...CONTRACT_FIELD_ALIASES,
    ]),
  ]),
);

const CUSTOM_FIELD_SEED = `
  insert into fieldsCombined (fieldID, fieldName, custom)
    values (13, 'shelfLocation', 1);
  insert into itemDataValues (valueID, value) values (103, 'Shelf 4B');
  insert into itemData (itemID, fieldID, valueID) values (1, 13, 103);
`;
const SEEDED_CUSTOM_FIELDS = ["shelfLocation"];
const SAMPLE_OPTIONS = {
  provenance: { kind: "sample", id: "journal-article" },
  revision: snapshotRevision,
} as const;

describe("exportItemSnapshot", () => {
  it("exports snapshot roots without reading template descriptions or examples", () => {
    using fixture = createFixture();
    using restore = new DisposableStack();
    for (const contract of [fullContract, runtimeContract]) {
      const types = contract.types;
      restore.defer(() => {
        contract.types = types;
      });
      contract.types = guardContract(types);
    }
    const snapshot = exportItemSnapshot(
      fixture.client,
      { library: { type: "personal" }, key: "MAIN2345" },
      SAMPLE_OPTIONS,
    );
    expect(snapshot.roots.note.title).toBe("An exported paper");
    expect(snapshot.roots.filename.title).toBe("An exported paper");
    expect(snapshot.roots.annotations).toHaveLength(1);
  });

  it("exports the selected Item with contract identity and provenance", () => {
    using fixture = createFixture();

    const snapshot = exportItemSnapshot(
      fixture.client,
      { library: { type: "personal" }, key: "MAIN2345" },
      SAMPLE_OPTIONS,
    );

    expect(snapshot).toMatchObject({
      contractVersion: CONTRACT_VERSION,
      item: {
        key: "MAIN2345",
        indexedKey: "MAIN2345",
        itemType: "journalArticle",
        title: "An exported paper",
        library: { type: "personal" },
      },
      provenance: { kind: "sample", id: "journal-article" },
      roots: {
        note: { title: "An exported paper" },
        filename: { title: "An exported paper" },
        annotations: [{ text: "Reviewed annotation text" }],
      },
      descriptors: {
        note: {
          stringCoercions: arrayContaining([{ path: ["date"], value: "2026" }]),
          temporalValues: arrayContaining([
            { path: ["dateAdded"], type: "Temporal.Instant" },
          ]),
          graphReferences: anyOf(Array),
        },
      },
    });
    expect(snapshot.revision).toHaveLength(64);
    expect(
      snapshot.revision
        .split("")
        .every((character) => "0123456789abcdef".includes(character)),
    ).toBe(true);
  });

  it("carries the text of each annotation as Zotero shows it", () => {
    using fixture = createFixture(`
      update itemAnnotations
        set text = '<i>E</i> List<String> US$5', comment = 'H<sub>2</sub>O';
    `);

    const { annotationTexts, roots } = exportItemSnapshot(
      fixture.client,
      { library: { type: "personal" }, key: "MAIN2345" },
      SAMPLE_OPTIONS,
    );

    expect(annotationTexts).toEqual({
      [roots.annotations[0]!.key as string]: {
        text: "E List<String> US$5",
        comment: "H2O",
      },
    });
  });

  it("carries the Item as a Profile Match reads it", () => {
    using fixture = createFixture();

    const snapshot = exportItemSnapshot(
      fixture.client,
      { library: { type: "personal" }, key: "MAIN2345" },
      SAMPLE_OPTIONS,
    );

    const item = queryItemFrom(snapshot.seed!);
    const holds = (filter: string) => {
      const planned = planItemFilter(filter);
      if (!("matches" in planned)) throw new Error(planned.message);
      return planned.matches(item);
    };
    expect(holds('itemType == "journalArticle" && library == "personal"')).toBe(
      true,
    );
    expect(holds('title == "An exported paper"')).toBe(true);
    expect(holds('itemType == "book"')).toBe(false);
  });

  it("redacts host data and records unavailable values explicitly", () => {
    using fixture = createFixture();

    const snapshot = exportItemSnapshot(
      fixture.client,
      { library: { type: "personal" }, key: "MAIN2345" },
      SAMPLE_OPTIONS,
    );
    const json = JSON.stringify(snapshot);

    expect(json).not.toContain("/Users/researcher/Zotero/storage/paper.pdf");
    expect(json).not.toContain("PRIVATE_ATTACHMENT_CONTENT");
    expect(json).not.toContain("PRIVATE CHILD NOTE BODY");
    expect(snapshot.unavailable).toEqual(
      expect.arrayContaining([
        {
          path: "zt.attachments[0].filePath",
          reason: "Attachment paths are not included in Item Snapshots.",
        },
        {
          path: "zt.attachments[0].fileLink",
          reason: "The Attachment has no permitted vault-relative target.",
        },
      ]),
    );
    expect(snapshot.unavailable.map(({ path }) => path)).not.toContain(
      "zt.notes[0].noteLink",
    );
  });

  it("drops a Zotero field the generated schema does not declare", () => {
    using fixture = createFixture(CUSTOM_FIELD_SEED);

    const snapshot = exportItemSnapshot(
      fixture.client,
      { library: { type: "personal" }, key: "MAIN2345" },
      SAMPLE_OPTIONS,
    );

    expect(snapshot.roots.note).not.toHaveProperty("undeclaredZoteroField");
    expect(snapshot.roots.filename).not.toHaveProperty("undeclaredZoteroField");
    expect(JSON.stringify(snapshot)).not.toContain(
      "A value only a future Zotero declares",
    );
    expect(snapshot.roots.note).toMatchObject({ shelfLocation: "Shelf 4B" });
    expect(snapshot.roots.filename).toMatchObject({
      shelfLocation: "Shelf 4B",
    });
  });

  it("exports no key the contract and the Zotero schema leave undeclared", () => {
    using fixture = createFixture(CUSTOM_FIELD_SEED);

    const snapshot = exportItemSnapshot(
      fixture.client,
      { library: { type: "personal" }, key: "MAIN2345" },
      SAMPLE_OPTIONS,
    );

    const undeclared = [
      ...undeclaredKeys(snapshot.roots.note, noteSchema, "roots.note"),
      ...undeclaredKeys(
        snapshot.roots.filename,
        filenameSchema,
        "roots.filename",
      ),
      ...snapshot.roots.annotations.flatMap((annotation, index) =>
        undeclaredKeys(
          annotation,
          annotationSchema,
          `roots.annotations[${index}]`,
        ),
      ),
    ];

    expect(undeclared).toEqual([]);
  });

  it("carries the web link the note carries, personal or group", () => {
    using fixture = createFixture();

    const personal = exportItemSnapshot(
      fixture.client,
      { library: { type: "personal" }, key: "MAIN2345" },
      SAMPLE_OPTIONS,
    );
    const group = exportItemSnapshot(
      fixture.client,
      { library: { type: "group", groupID: 4242 }, key: "GRUP2345" },
      SAMPLE_OPTIONS,
    );

    expect(personal.roots.note.weblink).toBe(
      "https://www.zotero.org/ada_researcher/items/MAIN2345",
    );
    expect(personal.unavailable).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ path: "zt.weblink" })]),
    );
    expect(group.roots.note.weblink).toBe(
      "https://www.zotero.org/groups/4242/items/GRUP2345",
    );
    expect(group.unavailable).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ path: "zt.weblink" })]),
    );
  });

  it("reports unavailable values on the annotation roots", () => {
    using fixture = createFixture();

    const snapshot = exportItemSnapshot(
      fixture.client,
      { library: { type: "personal" }, key: "MAIN2345" },
      SAMPLE_OPTIONS,
    );

    expect(snapshot.roots.annotations).toHaveLength(1);
    expect(snapshot.unavailable).toEqual(
      expect.arrayContaining([
        {
          path: "annotations[0].zt.parentAttachment.filePath",
          reason: "Attachment paths are not included in Item Snapshots.",
        },
      ]),
    );
    expect(snapshot.roots.annotations[0]).toMatchObject({
      parentItem: {
        weblink: "https://www.zotero.org/ada_researcher/items/MAIN2345",
      },
    });
    expect(snapshot.unavailable.map(({ path }) => path)).not.toContain(
      "annotations[0].zt.parentItem.weblink",
    );
  });

  it("keeps every exported root valid against the current contract", () => {
    using fixture = createFixture();
    const snapshot = exportItemSnapshot(
      fixture.client,
      { library: { type: "personal" }, key: "MAIN2345" },
      SAMPLE_OPTIONS,
    );
    const ajv = new Ajv2020({ strict: true });

    for (const [schema, data] of [
      [noteSchema, snapshot.roots.note],
      [filenameSchema, snapshot.roots.filename],
      [annotationSchema, snapshot.roots.annotations[0]],
    ] as const) {
      const validate = ajv.compile(schema);
      expect(validate(data)).toBe(true);
    }
  });

  it("includes only selected vault-relative link targets", () => {
    using fixture = createFixture();
    const snapshot = exportItemSnapshot(
      fixture.client,
      { library: { type: "personal" }, key: "MAIN2345" },
      {
        ...SAMPLE_OPTIONS,
        vaultTargets: {
          notes: { NOTE2345: "Notes/Reading note.md" },
          attachments: { ATCH2345: "Attachments/paper.pdf" },
        },
      },
    );

    expect(snapshot.roots.note).toMatchObject({
      attachments: [
        { fileLink: { value: "[[Attachments/paper.pdf|paper.pdf]]" } },
      ],
      notes: [
        {
          noteLink: {
            value: "[[Notes/Reading note.md|Reading note]]",
          },
        },
      ],
      annotations: [
        {
          fileLink: {
            value: "[[Attachments/paper.pdf#page=7|paper.pdf]]",
          },
        },
      ],
    });
    expect(snapshot.unavailable).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: "zt.attachments[0].fileLink" }),
        expect.objectContaining({ path: "zt.notes[0].noteLink" }),
      ]),
    );
  });

  it("rejects absolute and parent-traversing vault targets", () => {
    using fixture = createFixture();
    const exportWithTarget = (path: string) =>
      exportItemSnapshot(
        fixture.client,
        { library: { type: "personal" }, key: "MAIN2345" },
        {
          ...SAMPLE_OPTIONS,
          vaultTargets: { attachments: { ATCH2345: path } },
        },
      );

    expect(() => exportWithTarget("/outside/paper.pdf")).toThrow(
      "absolute path",
    );
    expect(() => exportWithTarget("Attachments/../paper.pdf")).toThrow(
      "must be vault-relative",
    );
  });

  it("rejects an absolute path in connected provenance", () => {
    using fixture = createFixture();

    expect(() =>
      exportItemSnapshot(
        fixture.client,
        { library: { type: "personal" }, key: "MAIN2345" },
        {
          provenance: {
            kind: "connected",
            installationId: "installation-1",
            vault: "/Users/researcher/Vault",
          },
          revision: snapshotRevision,
        },
      ),
    ).toThrow("absolute path");
  });
});

function undeclaredKeys(
  value: unknown,
  rootSchema: Record<string, unknown>,
  rootPath: string,
): string[] {
  const walk = (
    entry: unknown,
    schema: Record<string, unknown>,
    path: string,
  ): string[] => {
    const node = resolveSchema(schema, rootSchema);
    if (Array.isArray(entry)) {
      const items = node.items as Record<string, unknown> | undefined;
      return items
        ? entry.flatMap((element, index) =>
            walk(element, items, `${path}[${index}]`),
          )
        : [];
    }
    if (typeof entry !== "object" || entry === null) return [];

    const record = entry as Record<string, unknown>;
    if (MARKER_KEYS.some((key) => key in record)) return [];
    const properties = node.properties as
      | Record<string, Record<string, unknown>>
      | undefined;
    if (!properties) return [];

    const itemType = record.itemType;
    const fields =
      typeof itemType === "string"
        ? ZOTERO_FIELD_NAMES.get(itemType)
        : undefined;
    return Object.entries(record).flatMap(([key, member]) => {
      if (Object.hasOwn(properties, key))
        return walk(member, properties[key] ?? {}, `${path}.${key}`);
      return fields?.has(key) || SEEDED_CUSTOM_FIELDS.includes(key)
        ? []
        : [`${path}.${key}`];
    });
  };
  return walk(value, rootSchema, rootPath);
}

function resolveSchema(
  schema: Record<string, unknown>,
  root: Record<string, unknown>,
): Record<string, unknown> {
  const reference = schema.$ref;
  if (typeof reference !== "string") return schema;
  const name = reference.replace("#/$defs/", "");
  const defs = root.$defs as Record<string, Record<string, unknown>>;
  return defs[name] ?? {};
}

function createFixture(extraSeed?: string): {
  client: ReturnType<typeof createClient>;
  [Symbol.dispose](): void;
} {
  const client = createClient(":memory:");
  const sqlite = client.sqlite;
  try {
    seed(sqlite);
    if (extraSeed) sqlite.exec(extraSeed);
    return {
      client,
      [Symbol.dispose]() {
        sqlite.close();
      },
    };
  } catch (error) {
    sqlite.close();
    throw error;
  }
}

function seed(sqlite: DatabaseSync): void {
  createFixtureSchema(sqlite);
  sqlite.exec(`
    insert into libraries (libraryID, type, editable, filesEditable)
      values (1, 'user', 1, 1), (5, 'group', 1, 1);
    insert into groups (groupID, libraryID, name)
      values (4242, 5, 'Shared reading');
    insert into settings (setting, key, value)
      values ('account', 'username', 'Ada Researcher');
    insert into itemTypes (itemTypeID, typeName)
      values
        (1, 'journalArticle'),
        (2, 'attachment'),
        (3, 'annotation'),
        (4, 'note');
    insert into fieldsCombined (fieldID, fieldName, custom)
      values
        (10, 'title', 0),
        (11, 'citationKey', 0),
        (12, 'date', 0),
        (14, 'undeclaredZoteroField', 0);
    insert into itemDataValues (valueID, value)
      values
        (100, 'An exported paper'),
        (101, 'exported2026'),
        (102, '2026'),
        (104, 'A value only a future Zotero declares');
    insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key)
      values
        (1, 1, '2026-01-01 00:00:00', '2026-01-02 00:00:00', 1, 'MAIN2345'),
        (2, 2, '2026-01-01 00:00:00', '2026-01-02 00:00:00', 1, 'ATCH2345'),
        (3, 3, '2026-01-01 00:00:00', '2026-01-02 00:00:00', 1, 'ANNO2345'),
        (4, 4, '2026-01-01 00:00:00', '2026-01-02 00:00:00', 1, 'NOTE2345'),
        (5, 1, '2026-01-01 00:00:00', '2026-01-02 00:00:00', 5, 'GRUP2345');
    insert into itemData (itemID, fieldID, valueID)
      values
        (1, 10, 100), (1, 11, 101), (1, 12, 102), (1, 14, 104),
        (5, 10, 100);
    insert into itemAttachments (itemID, parentItemID, linkMode, contentType, path)
      values (
        2, 1, 2, 'application/pdf',
        '/Users/researcher/Zotero/storage/paper.pdf'
      );
    insert into itemAnnotations (
      itemID, parentItemID, type, text, comment, color, pageLabel, sortIndex,
      position, isExternal
    ) values (
      3, 2, 1, 'Reviewed annotation text', null, '#ffd400', '7',
      '00000|000001|00000', '{"pageIndex":6,"rects":[]}', 0
    );
    insert into itemNotes (itemID, parentItemID, note, title)
      values (4, 1, '<p>PRIVATE CHILD NOTE BODY</p>', 'Reading note');
    create table fulltextWords (wordID integer primary key, word text not null);
    create table fulltextItemWords (wordID integer not null, itemID integer not null);
    insert into fulltextWords (wordID, word)
      values (1, 'PRIVATE_ATTACHMENT_CONTENT');
    insert into fulltextItemWords (wordID, itemID) values (1, 2);
  `);
}
