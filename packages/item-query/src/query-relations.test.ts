import { Cause, Effect } from "effect";
import { afterAll, beforeAll, expect, it } from "vitest";

import {
  BULK_LIBRARY,
  seedBulkLibrary,
  seedBulkAttachments,
  seedBulkAnnotations,
  openScenarioDatabase,
  SCENARIO_LIBRARIES,
} from "@zotlit/db-testing/scenario";
import type { ScenarioDatabase } from "@zotlit/db-testing/scenario";
import { connectClient } from "@zotlit/db/client/node";
import type { NodeDatabaseClient } from "@zotlit/db/client/node";

import { runEffect } from "./__fixtures__/test-helpers.ts";
import { isItemQueryError } from "./error.ts";
import {
  collectQuery,
  ITEMS,
  ATTACHMENTS,
  ANNOTATIONS,
  AttachmentFileResolver,
} from "./index.ts";
import { PRODUCTION_TUNING } from "./tuning.ts";

let scenario: ScenarioDatabase<NodeDatabaseClient>;
beforeAll(() => {
  scenario = openScenarioDatabase(connectClient, { annotations: true });
});
afterAll(() => scenario.close());

it.each([
  [ITEMS, 'custom["review.status"]'],
  [ATTACHMENTS, 'item.custom["review.status"]'],
  [ANNOTATIONS, 'item.custom["review.status"]'],
  [ITEMS, 'attachments[0].item.custom["review.status"]'],
] as const)(
  "reads the source vocabulary once when %s groups by %s",
  async (dataset, group) => {
    const { exit, events } = await runEffect(
      collectQuery(dataset, {
        libraries: [SCENARIO_LIBRARIES.personal],
        group,
        fields: [],
        sort: [],
      }),
      { client: scenario.db },
    );
    if (exit._tag === "Failure") throw Cause.squash(exit.cause);
    expect(exit.value.groups!.some((group) => group.value === "done")).toBe(
      true,
    );
    const statements = events.flatMap((event) =>
      event.type === "statement" &&
      event.statement.reader === "field-vocabulary"
        ? [event.statement]
        : [],
    );
    expect(statements).toHaveLength(2);
  },
);

it.each([
  'if(true, attachments, []).filter(value.title == "Full Text PDF").length > 0',
  'if(false, [], attachments).filter(value.title == "Full Text PDF").length > 0',
  'if(false, attachments, annotations[0].item.attachments).filter(value.title == "Full Text PDF").length > 0',
  'if(true, annotations[0].item.attachments, attachments).filter(value.title == "Full Text PDF").length > 0',
])("keeps record navigation and hydration through %s", async (filter) => {
  const { exit } = await runEffect(
    collectQuery(ITEMS, {
      libraries: [SCENARIO_LIBRARIES.personal],
      filter,
      fields: [],
      sort: [],
    }),
    { client: scenario.db },
  );
  if (exit._tag === "Failure") throw Cause.squash(exit.cause);
  expect(exit.value.rows!.map((row) => row.indexedKey)).toEqual(["ART2FULL"]);
});

it("reports a typed Fault for record navigation through incompatible conditional lists", async () => {
  const { exit } = await runEffect(
    collectQuery(ITEMS, {
      libraries: [SCENARIO_LIBRARIES.personal],
      filter:
        'if(true, attachments, annotations).filter(value.title == "Full Text PDF").length > 0',
      fields: [],
    }),
    { client: scenario.db },
  );
  expect(exit._tag).toBe("Failure");
  if (exit._tag !== "Failure") throw new Error("Expected the query to fail");
  expect(Cause.squash(exit.cause)).toMatchObject({
    code: "unknown-property",
  });
});

it.each([
  'annotations.filter(value.color == "yellow").length > 0',
  'annotations.filter("yellow" == value.color).length > 0',
  'attachments.filter(value.annotations.filter(value.color == "yellow").length > 0).length > 0',
  'attachments.map(value.annotations).flat().filter(value.color == "yellow").length > 0',
])("keeps Annotation color aliases inside %s", async (filter) => {
  const libraries = [SCENARIO_LIBRARIES.personal];
  const marks = await runEffect(
    collectQuery(ANNOTATIONS, {
      libraries,
      filter: 'color == "yellow"',
      fields: [],
      sort: [],
    }),
    { client: scenario.db },
  );
  if (marks.exit._tag === "Failure") throw Cause.squash(marks.exit.cause);
  const expected = [
    ...new Set(
      marks.exit.value.rows!.map(
        (row) => row.itemIndexedKey ?? row.attachmentIndexedKey,
      ),
    ),
  ];
  expect(expected).toEqual(["ART2FULL", "PDF2SOLO"]);
  const { exit } = await runEffect(
    collectQuery(ITEMS, {
      libraries,
      filter,
      fields: [],
      sort: [],
    }),
    { client: scenario.db },
  );
  if (exit._tag === "Failure") throw Cause.squash(exit.cause);
  expect(exit.value.rows!.map((row) => row.indexedKey)).toEqual(expected);
});

it.each([
  'attachments.filter(value.indexedKey == "PDF2LIVEg118").length > 0',
  'attachments.filter("PDF2LIVEg118" == value.indexedKey).length > 0',
  'attachments.filter(["PDF2LIVEg118"].contains(value.indexedKey)).length > 0',
  'attachments.filter(value.item.indexedKey == "ART2FULLg118").length > 0',
  'attachments.filter(value.annotations.filter(value.indexedKey == "ANN2HGHTg118").length > 0).length > 0',
  'annotations.filter(value.attachment.indexedKey == "PDF2LIVEg118").length > 0',
  'annotations.filter(value.item.attachments.filter(value.indexedKey == "PDF2LIVEg118").length > 0).length > 0',
])("warns for an out-of-scope Indexed Key inside %s", async (filter) => {
  const { exit } = await runEffect(
    collectQuery(ITEMS, {
      libraries: [SCENARIO_LIBRARIES.personal],
      filter,
      fields: [],
    }),
    { client: scenario.db },
  );
  if (exit._tag === "Failure") throw Cause.squash(exit.cause);
  expect(exit.value.rows).toEqual([]);
  expect(exit.value.warnings).toMatchObject([
    {
      code: "key-outside-target-libraries",
      severity: "warning",
    },
  ]);
  expect(exit.value.warnings).toHaveLength(1);
  expect(exit.value.warnings[0]!.message).toContain("group:118");
  expect(exit.value.warnings[0]!.hint).not.toContain("library=");
  expect(exit.value.warnings[0]!.suggestions).toEqual([]);
});

it("finds papers with no usable PDF on this machine", async () => {
  const { exit } = await runEffect(
    collectQuery(ITEMS, {
      libraries: [SCENARIO_LIBRARIES.personal],
      filter:
        'attachments.filter(value.contentType == "application/pdf" && value.exists).isEmpty()',
      fields: ["title", "attachments[].path"],
      sort: [],
    }).pipe(
      Effect.provideService(AttachmentFileResolver, (attachment) =>
        Effect.succeed({
          path: attachment.key === "PDF2LIVE" ? "/paper.pdf" : null,
          exists: attachment.key === "PDF2LIVE",
        }),
      ),
    ),
    { client: scenario.db },
  );
  if (exit._tag === "Failure") throw Cause.squash(exit.cause);
  expect(
    exit.value.rows!.map((row) => [
      row.indexedKey,
      row.values["attachments[].path"],
    ]),
  ).toEqual([
    ["ALS2CNFL", []],
    ["BK2MNTH2", []],
    ["CHP2YEAR", []],
    ["CNF2TEXT", []],
    ["PDF2SOLO", [null]],
    ["RPT2NDTE", []],
    ["TIE2AAAA", []],
    ["TIE2BBBB", []],
    ["TIE2CCCC", []],
    ["UNI2CDE2", []],
  ]);
});

it("finds papers with yellow marks inside their files, with value and index bound at each level", async () => {
  const { exit } = await runEffect(
    collectQuery(ITEMS, {
      libraries: [SCENARIO_LIBRARIES.personal],
      filter:
        'attachments.filter(index == 0 && value.annotations.filter(index == 0 && value.color == "#ffd400" && value.tags.contains("method")).length > 0).length > 0',
      fields: ["attachments[].annotations[].text", "annotations.length"],
      sort: [],
    }),
    { client: scenario.db },
  );
  if (exit._tag === "Failure") throw Cause.squash(exit.cause);
  expect(exit.value.rows!.map((row) => row.indexedKey)).toEqual([
    "ART2FULL",
    "PDF2SOLO",
  ]);
  expect(exit.value.rows![1]!.values["annotations.length"]).toBe(1);
  expect(exit.value.rows![0]!.values["annotations.length"]).toBe(12);
  expect(
    exit.value.rows![0]!.values["attachments[].annotations[].text"],
  ).toEqual([
    [
      "A <i>formatted</i> excerpt",
      "A <i>formatted</i> excerpt",
      "Linked excerpt",
      "Linked excerpt",
      "Linked excerpt",
      "Linked excerpt",
    ],
    [
      "an exact match",
      "A <i>formatted</i> excerpt",
      "A <i>formatted</i> excerpt",
      "A <i>formatted</i> excerpt",
      "A <i>formatted</i> excerpt",
      "A <i>formatted</i> excerpt",
    ],
    [],
    [],
  ]);
});

it("reaches a mark's file and paper from a Relation List", async () => {
  const { exit } = await runEffect(
    collectQuery(ITEMS, {
      libraries: [SCENARIO_LIBRARIES.personal],
      filter:
        'annotations.filter(value.attachment.title == "Full Text PDF" && value.item.title == title).length > 0',
      fields: [
        "attachments",
        "annotations[0]",
        "annotations[].attachment.tags",
        "attachments[0].item",
      ],
      sort: [],
    }),
    { client: scenario.db },
  );
  if (exit._tag === "Failure") throw Cause.squash(exit.cause);
  expect(exit.value.rows!.map((row) => row.indexedKey)).toEqual(["ART2FULL"]);
  expect(exit.value.rows![0]!.values["annotations[0]"]).toEqual({
    indexedKey: "ANN2LINK",
    type: "highlight",
    text: "A <i>formatted</i> excerpt",
    comment: "<b>Comment</b>",
    pageLabel: "iv",
    pageIndex: 0,
  });
  expect(exit.value.rows![0]!.values["attachments[0].item"]).toEqual({
    indexedKey: "ART2FULL",
    title: "Exact Matching in Literature Review",
    citationKey: null,
  });
});

it.each([
  [
    "papers in a Collection with no highlight yet",
    'collections.within("Thesis") && annotations.filter(value.type == "highlight").isEmpty()',
    ["CHP2YEAR"],
  ],
  [
    "papers with more than one PDF",
    'attachments.filter(value.contentType == "application/pdf").length > 1',
    ["ART2FULL"],
  ],
  [
    "papers with marks tagged method",
    'annotations.filter(value.tags.contains("method") && value.dateModified.year == 2024).length > 0',
    ["ART2FULL", "PDF2SOLO"],
  ],
  [
    "papers with no Attachment",
    '!attachments && key == "RPT2NDTE"',
    ["RPT2NDTE"],
  ],
  [
    "papers whose Attachment list is empty",
    'attachments.isEmpty() && key == "RPT2NDTE"',
    ["RPT2NDTE"],
  ],
  [
    "papers with marks reached through a map",
    'attachments.map(value.annotations).flat().filter(value.color == "#ffd400").length > 0',
    ["ART2FULL", "PDF2SOLO"],
  ],
] as const)("finds %s", async (_question, filter, keys) => {
  const { exit } = await runEffect(
    collectQuery(ITEMS, {
      libraries: [SCENARIO_LIBRARIES.personal],
      filter,
      fields: [],
      sort: [],
    }),
    { client: scenario.db },
  );
  if (exit._tag === "Failure") throw Cause.squash(exit.cause);
  expect(exit.value.rows!.map((row) => row.indexedKey)).toEqual(keys);
});

it.each(["attachments", "annotations", "notes"] as const)(
  "gives for a test of an empty %s list the papers that the whole list gives, with children that Zotero hides",
  async (relation) => {
    using source = openScenarioDatabase(connectClient, { annotations: true });
    const { sqlite } = source;
    const itemID = (key: string) =>
      (
        sqlite
          .prepare("select itemID from items where key = ? and libraryID = 1")
          .get(key) as { itemID: number }
      ).itemID;
    const add = (key: string, type: string) =>
      Number(
        sqlite
          .prepare(
            "insert into items (itemTypeID, libraryID, key) select itemTypeID, 1, ? from itemTypesCombined where typeName = ?",
          )
          .run(key, type).lastInsertRowid,
      );
    const attach = (key: string, parent: number, linkMode: number) => {
      const id = add(key, "attachment");
      sqlite
        .prepare(
          "insert into itemAttachments (itemID, parentItemID, linkMode, contentType) values (?, ?, ?, 'application/pdf')",
        )
        .run(id, parent, linkMode);
      return id;
    };
    const annotate = (key: string, parent: number) => {
      const id = add(key, "annotation");
      sqlite
        .prepare(
          "insert into itemAnnotations (itemID, parentItemID, type, sortIndex, position, isExternal) values (?, ?, 1, '0', '{}', 0)",
        )
        .run(id, parent);
      return id;
    };
    const trash = (id: number) =>
      sqlite.prepare("insert into deletedItems (itemID) values (?)").run(id);
    const file = attach("PDF9TRSH", itemID("TIE2AAAA"), 0);
    annotate("ANN9FILE", file);
    trash(file);
    trash(annotate("ANN9TRSH", attach("PDF9LIVE", itemID("TIE2BBBB"), 0)));
    const embeddedImage = 4;
    attach("IMG9EMBD", itemID("TIE2CCCC"), embeddedImage);
    const note = add("NTE9TRSH", "note");
    sqlite
      .prepare(
        "insert into itemNotes (itemID, parentItemID, note) values (?, ?, '')",
      )
      .run(note, itemID("CHP2YEAR"));
    trash(note);
    const query = async (request: { filter?: string; fields: string[] }) => {
      const { exit } = await runEffect(
        collectQuery(ITEMS, {
          libraries: Object.values(SCENARIO_LIBRARIES),
          sort: [],
          ...request,
        }),
        { client: source.db },
      );
      if (exit._tag === "Failure") throw Cause.squash(exit.cause);
      return exit.value.rows!;
    };
    const lengths = (await query({ fields: [`${relation}.length`] })).map(
      (row) =>
        [row.indexedKey, row.values[`${relation}.length`] as number] as const,
    );
    const papers = (keep: (length: number) => boolean) =>
      lengths.flatMap(([key, length]) => (keep(length) ? [key] : []));
    const present = papers((length) => length > 0);
    const absent = papers((length) => length === 0);
    expect(present).toContain("ART2FULL");
    expect(absent).toContain("CHP2YEAR");
    for (const [filter, expected] of [
      [`${relation}.length > 0`, present],
      [`${relation}.length >= 1`, present],
      [`${relation}.length != 0`, present],
      [`!${relation}.isEmpty()`, present],
      [`${relation}.isEmpty()`, absent],
      [`${relation}.length == 0`, absent],
      [`${relation}.length <= 0`, absent],
      [`${relation}.length < 1`, absent],
      [`!${relation}`, absent],
      [
        `!${relation}.isEmpty() && ${relation}.length > 1`,
        papers((length) => length > 1),
      ],
    ] as const)
      expect(
        (await query({ filter, fields: [] })).map((row) => row.indexedKey),
        filter,
      ).toEqual(expected);
  },
);

it("tests the colors of the annotations of a paper without a read of the annotations", async () => {
  using source = openScenarioDatabase(connectClient);
  const { sqlite } = source;
  sqlite.exec(`
    insert into items (itemID, itemTypeID, libraryID, key)
      select 9000 + paper.key * 10 + child.value ->> 0, t.itemTypeID, 1, 'CLR9' || paper.key || (child.value ->> 1)
      from json_each('["#ffd400", "#FFD400", "#ff6666", "#abcdef", "#ABCDEF", "", "#ffd400", "#ffd400"]') as paper,
        json_each('[[0, "PPR", "book"], [1, "PDF", "attachment"], [2, "ANN", "annotation"]]') as child
        join itemTypesCombined as t on t.typeName = child.value ->> 2;
    insert into itemAttachments (itemID, parentItemID, linkMode, contentType)
      select itemID, itemID - 1, 0, 'application/pdf' from items where key like 'CLR9_PDF';
    insert into itemAnnotations (itemID, parentItemID, type, color, sortIndex, position, isExternal)
      select 9000 + paper.key * 10 + 2, 9000 + paper.key * 10 + 1, 1, nullif(paper.value, ''), '0', '{}', 0
      from json_each('["#ffd400", "#FFD400", "#ff6666", "#abcdef", "#ABCDEF", "", "#ffd400", "#ffd400"]') as paper;
    insert into deletedItems (itemID) values (9061), (9072);`);
  const find = async (filter: string) => {
    const { exit, events } = await runEffect(
      collectQuery(ITEMS, {
        libraries: [SCENARIO_LIBRARIES.personal],
        filter: `key.startsWith("CLR9") && ${filter}`,
        fields: [],
        sort: [],
      }),
      { client: source.db },
    );
    if (exit._tag === "Failure") throw Cause.squash(exit.cause);
    return {
      papers: exit.value.rows!.map((row) => row.indexedKey[4]).join(""),
      readsAnnotations: events.some(
        (event) =>
          event.type === "statement" &&
          event.statement.reader === "item-annotations",
      ),
    };
  };
  for (const [test, papers, others] of [
    ['value.colorName == "yellow"', "01", "234567"],
    ['value.color == "#ffd400"', "0", "1234567"],
    ['value.color == "#abcdef"', "3", "0124567"],
    ['"red" == value.colorName || value.color == "#ABCDEF"', "24", "013567"],
    ['value.colorName == "no color"', "", "01234567"],
  ] as const) {
    const list = `annotations.filter(${test})`;
    const loaded = `annotations.filter(${test}).filter(value.key != "")`;
    for (const [filter, expected] of [
      [`${list}.length > 0`, papers],
      [`!(${list}.length > 0)`, others],
      [`${list}.isEmpty()`, others],
    ] as const)
      expect(await find(filter), filter).toEqual({
        papers: expected,
        readsAnnotations: false,
      });
    expect(await find(`${loaded}.length > 0`), loaded).toEqual({
      papers,
      readsAnnotations: true,
    });
  }
  expect(
    await find('annotations.filter(value.colorName == "yellow").length == 1'),
  ).toEqual({ papers: "01", readsAnnotations: true });
});

it("lists the number of marks on each file", async () => {
  const { exit } = await runEffect(
    collectQuery(ATTACHMENTS, {
      libraries: [SCENARIO_LIBRARIES.personal],
      fields: ["annotations.length", "item"],
      sort: [],
    }),
    { client: scenario.db },
  );
  if (exit._tag === "Failure") throw Cause.squash(exit.cause);
  expect(
    exit.value.rows!.map((row) => [
      row.indexedKey,
      row.values["annotations.length"],
    ]),
  ).toEqual([
    ["PDF2LINK", 6],
    ["PDF2LIVE", 6],
    ["PDF2SOLO", 1],
    ["URL2LIVE", 0],
    ["WEB2LIVE", 0],
  ]);
  expect(exit.value.rows![0]!.values.item).toEqual({
    indexedKey: "ART2FULL",
    title: "Exact Matching in Literature Review",
    citationKey: null,
  });
});

it("keeps missing paths in place and projects fixed summaries for files and marks", async () => {
  const { exit } = await runEffect(
    collectQuery(ITEMS, {
      libraries: [SCENARIO_LIBRARIES.personal],
      filter: 'key == "ART2FULL"',
      sort: [],
      fields: [
        "attachments",
        "attachments[].path",
        "annotations",
        "annotations[].text",
        "attachments[4].path",
      ],
    }).pipe(
      Effect.provideService(AttachmentFileResolver, (attachment) =>
        Effect.succeed({
          path: attachment.key === "PDF2LIVE" ? "/paper.pdf" : null,
          exists: attachment.key === "PDF2LIVE",
        }),
      ),
    ),
    { client: scenario.db },
  );
  if (exit._tag === "Failure") throw Cause.squash(exit.cause);
  const values = exit.value.rows![0]!.values;
  expect(values["attachments[].path"]).toEqual([
    null,
    "/paper.pdf",
    null,
    null,
  ]);
  expect(values["attachments[4].path"]).toBeNull();
  expect(values.attachments).toEqual([
    {
      indexedKey: "PDF2LINK",
      title: "linkedAttachment",
      contentType: "application/pdf",
      linkMode: "linked_file",
      path: null,
      exists: false,
    },
    {
      indexedKey: "PDF2LIVE",
      title: "Full Text PDF",
      contentType: "application/pdf",
      linkMode: "imported_file",
      path: "/paper.pdf",
      exists: true,
    },
    {
      indexedKey: "URL2LIVE",
      title: "linkedUrlAttachment",
      contentType: "text/html",
      linkMode: "linked_url",
      path: null,
      exists: false,
    },
    {
      indexedKey: "WEB2LIVE",
      title: "snapshotAttachment",
      contentType: "text/html",
      linkMode: "imported_url",
      path: null,
      exists: false,
    },
  ]);
  expect(values.annotations).toHaveLength(12);
  for (const record of values.annotations as Record<string, unknown>[])
    expect(Object.keys(record)).toEqual([
      "indexedKey",
      "type",
      "text",
      "comment",
      "pageLabel",
      "pageIndex",
    ]);
  expect(values["annotations[].text"]).toHaveLength(12);
});

it.each(["annotations.length", "attachments[].title"])(
  "explains why a paper cannot be sorted by %s",
  async (field) => {
    const { exit } = await runEffect(
      collectQuery(ITEMS, {
        libraries: [SCENARIO_LIBRARIES.personal],
        sort: [{ field, direction: "desc" }],
      }),
      { client: scenario.db },
    );
    expect(exit._tag).toBe("Failure");
    if (exit._tag !== "Failure") throw new Error("Expected the query to fail");
    expect(Cause.squash(exit.cause)).toMatchObject({
      code: "unsortable-field",
    });
  },
);

it("uses a paper's custom review status while reading its files", async () => {
  const { exit } = await runEffect(
    collectQuery(ITEMS, {
      libraries: [SCENARIO_LIBRARIES.personal],
      filter:
        'attachments.filter(value.item.custom["review.status"] == "done").length > 0',
      fields: ['attachments[].item.custom["review.status"]'],
    }),
    { client: scenario.db },
  );
  if (exit._tag === "Failure") throw Cause.squash(exit.cause);
  expect(exit.value.rows!.map((row) => row.indexedKey)).toEqual(["ART2FULL"]);
  expect(
    exit.value.rows![0]!.values['attachments[].item.custom["review.status"]'],
  ).toEqual(["done", "done", "done", "done"]);
});

it("recognizes the same file through repeated list reads", async () => {
  const { exit } = await runEffect(
    collectQuery(ITEMS, {
      libraries: [SCENARIO_LIBRARIES.personal],
      filter:
        "attachments && attachments.contains(attachments[0]) && attachments == attachments",
      fields: [],
    }),
    { client: scenario.db },
  );
  if (exit._tag === "Failure") throw Cause.squash(exit.cause);
  expect(exit.value.rows!.map((row) => row.indexedKey)).toEqual([
    "ART2FULL",
    "PDF2SOLO",
  ]);
});

it.each([
  [ATTACHMENTS, 'annotations[].item.custom["missing.review"]'],
  [ANNOTATIONS, 'attachment.item.custom["missing.review"]'],
] as const)(
  "checks the source field in %s through %s",
  async (dataset, field) => {
    const { exit } = await runEffect(
      collectQuery(dataset, {
        libraries: [SCENARIO_LIBRARIES.personal],
        fields: [field],
      }),
      { client: scenario.db },
    );
    expect(exit._tag).toBe("Failure");
    if (exit._tag !== "Failure") throw new Error("Expected the query to fail");
    expect(Cause.squash(exit.cause)).toMatchObject({ code: "unknown-field" });
  },
);

it("reads fewer rows for a selective relation filter than its forced scan", async () => {
  const request = {
    libraries: [SCENARIO_LIBRARIES.personal],
    filter: 'annotations.filter(value.tags.contains("method")).length > 0',
    fields: [],
    sort: [],
  };
  const planned = await runEffect(collectQuery(ITEMS, request), {
    client: scenario.db,
  });
  const scanned = await runEffect(collectQuery(ITEMS, request), {
    client: scenario.db,
    tuning: { forceScan: true },
  });
  expect(planned.exit).toEqual(scanned.exit);
  const rows = (events: typeof planned.events) =>
    events.flatMap((event) =>
      event.type === "statement" &&
      ["scan-page", "universe-rows"].includes(event.statement.reader)
        ? event.statement.rows
        : [],
    ).length;
  expect(rows(planned.events)).toBeLessThan(rows(scanned.events));
  expect(
    planned.events.some(
      (event) =>
        event.type === "statement" &&
        event.statement.reader === "relation-candidate-set",
    ),
  ).toBe(true);
});

it.each([
  'attachments.filter(value.item.collections.contains("Thesis/Methods")).length > 0',
  'annotations.filter(value.item.collections.within("Thesis")).length >= 1',
  'attachments.filter(value.annotations.filter(value.item.collections.within("Thesis")).length > 0).length > 0',
])("lowers parent Collection paths inside %s", async (filter) => {
  const request = {
    libraries: [SCENARIO_LIBRARIES.personal],
    filter,
    fields: [],
    sort: [],
  };
  const actual = await runEffect(collectQuery(ITEMS, request), {
    client: scenario.db,
  });
  const scan = await runEffect(collectQuery(ITEMS, request), {
    client: scenario.db,
    tuning: { forceScan: true },
  });
  if (actual.exit._tag === "Failure") throw Cause.squash(actual.exit.cause);
  expect(actual.exit.value.rows!.map((row) => row.indexedKey)).toEqual([
    "ART2FULL",
  ]);
  expect(actual.exit).toEqual(scan.exit);
  expect(
    actual.events.some(
      (event) =>
        event.type === "statement" &&
        event.statement.reader === "relation-candidate-set",
    ),
  ).toBe(true);
});

it.each([
  [
    ITEMS,
    'attachments.filter(value.tags.contains("attachment-method")).length > 0',
    "attachment-candidate-set",
    ["ART2FULL"],
  ],
  [
    ITEMS,
    'attachments.filter(value.indexedKey == "PDF2LIVE").length >= 1',
    "attachment-candidate-set",
    ["ART2FULL"],
  ],
  [
    ITEMS,
    '!attachments.filter(value.contentType == "application/pdf").isEmpty()',
    "attachment-candidate-set",
    ["ART2FULL", "PDF2SOLO"],
  ],
  [
    ITEMS,
    'attachments.filter(value.linkMode == "linked_file").length > 0',
    "attachment-candidate-set",
    ["ART2FULL"],
  ],
  [
    ITEMS,
    'annotations.filter(value.color == "#ffd400").length >= 1',
    "annotation-candidate-set",
    ["ART2FULL", "PDF2SOLO"],
  ],
  [
    ITEMS,
    '!annotations.filter(value.type == "highlight").isEmpty()',
    "annotation-candidate-set",
    ["ART2FULL", "PDF2SOLO"],
  ],
  [
    ATTACHMENTS,
    'annotations.filter(value.key == "ANN2HGHT").length > 0',
    "annotation-candidate-set",
    ["PDF2LIVE"],
  ],
  [
    ATTACHMENTS,
    'annotations.filter(value.tags.contains("method")).length >= 1',
    "annotation-candidate-set",
    ["PDF2LINK", "PDF2LIVE", "PDF2SOLO"],
  ],
  [
    ATTACHMENTS,
    '!annotations.filter(value.color == "#ffd400").isEmpty()',
    "annotation-candidate-set",
    ["PDF2LINK", "PDF2LIVE", "PDF2SOLO"],
  ],
] as const)(
  "uses the element dataset's reader for %s %s",
  async (...[dataset, filter, reader, keys]) => {
    const request = {
      libraries: [SCENARIO_LIBRARIES.personal],
      filter,
      fields: [],
      sort: [],
    };
    const actual = await runEffect(collectQuery(dataset, request), {
      client: scenario.db,
    });
    const scan = await runEffect(collectQuery(dataset, request), {
      client: scenario.db,
      tuning: { forceScan: true },
    });
    if (actual.exit._tag === "Failure") throw Cause.squash(actual.exit.cause);
    expect(actual.exit.value.rows!.map((row) => row.indexedKey)).toEqual(keys);
    expect(actual.exit).toEqual(scan.exit);
    expect(
      actual.events.some(
        (event) =>
          event.type === "statement" && event.statement.reader === reader,
      ),
    ).toBe(true);
  },
);

it.each([
  "attachments.filter(value.exists).length > 0",
  'annotations.filter(value.tags.contains("method")).isEmpty()',
  '!(annotations.filter(value.tags.contains("method")).length > 0)',
  'annotations.filter(value.tags.contains("method")).length > 1',
  'annotations.filter(key == "ART2FULL").length > 0',
  'annotations.filter(value.type == "highlight" || index == 0).length > 0',
])("keeps the scan for %s", async (filter) => {
  const actual = await runEffect(
    collectQuery(ITEMS, {
      libraries: [SCENARIO_LIBRARIES.personal],
      filter,
      fields: [],
      sort: [],
    }),
    { client: scenario.db },
  );
  if (actual.exit._tag === "Failure") throw Cause.squash(actual.exit.cause);
  expect(
    actual.events.some(
      (event) =>
        event.type === "statement" && event.statement.reader === "scan-page",
    ),
  ).toBe(true);
  expect(
    actual.events.some(
      (event) =>
        event.type === "statement" &&
        event.statement.reader.endsWith("candidate-set"),
    ),
  ).toBe(false);
});

it.each([
  [ITEMS, "ART2FULL", "ART2FULL"],
  [ATTACHMENTS, "PDF2LIVE", "PDF2GRUP"],
  [ANNOTATIONS, "ANN2HGHT", "ANN2GRUP"],
] as const)(
  "projects and sorts keys in %s across Target Libraries",
  async (dataset, personalKey, groupKey) => {
    const parentKey = "ART2FULL";
    using scenario = openScenarioDatabase(connectClient, { annotations: true });
    scenario.sqlite
      .prepare("update items set key = ? where key = ? and libraryID = ?")
      .run(personalKey, groupKey, SCENARIO_LIBRARIES.group.libraryID);
    const fields = [
      "indexedKey",
      "key",
      ...(dataset === ITEMS ? [] : ["item.indexedKey", "item.key"]),
    ];
    for (const direction of ["asc", "desc"] as const) {
      for (const field of [
        "indexedKey",
        "key",
        ...(dataset === ITEMS ? [] : ["item.indexedKey", "item.key"]),
      ]) {
        const { exit } = await runEffect(
          collectQuery(dataset, {
            libraries: [SCENARIO_LIBRARIES.group, SCENARIO_LIBRARIES.personal],
            filter: `key == "${personalKey}"`,
            fields,
            sort: [{ field, direction }],
          }),
          { client: scenario.db },
        );
        if (exit._tag === "Failure") throw Cause.squash(exit.cause);
        const expected = [
          {
            indexedKey: personalKey,
            key: personalKey,
            ...(dataset === ITEMS
              ? {}
              : { "item.indexedKey": parentKey, "item.key": parentKey }),
          },
          {
            indexedKey: `${personalKey}g4815`,
            key: personalKey,
            ...(dataset === ITEMS
              ? {}
              : {
                  "item.indexedKey": `${parentKey}g4815`,
                  "item.key": parentKey,
                }),
          },
        ];
        if (direction === "desc" && field.endsWith("indexedKey"))
          expected.reverse();
        expect(exit.value.rows!.map((row) => row.values)).toEqual(expected);
      }
    }
  },
);

it("projects keys through Relation Lists and parents", async () => {
  const { exit } = await runEffect(
    collectQuery(ITEMS, {
      libraries: [SCENARIO_LIBRARIES.group],
      filter: 'key == "ART2FULL"',
      fields: [
        "attachments[].key",
        "attachments[].indexedKey",
        "annotations[].key",
        "annotations[].indexedKey",
        "annotations[].attachment.key",
        "annotations[].attachment.indexedKey",
        "attachments[].item.key",
      ],
    }),
    { client: scenario.db },
  );
  if (exit._tag === "Failure") throw Cause.squash(exit.cause);
  expect(exit.value.rows![0]!.values).toEqual({
    "attachments[].key": ["PDF2GRUP"],
    "attachments[].indexedKey": ["PDF2GRUPg4815"],
    "annotations[].key": ["ANN2GRUP"],
    "annotations[].indexedKey": ["ANN2GRUPg4815"],
    "annotations[].attachment.key": ["PDF2GRUP"],
    "annotations[].attachment.indexedKey": ["PDF2GRUPg4815"],
    "attachments[].item.key": ["ART2FULL"],
  });
});

it("orders parent Indexed Keys as text including group suffixes", async () => {
  using scenario = openScenarioDatabase(connectClient, { annotations: true });
  scenario.sqlite
    .prepare("update items set key = 'PDF2LIVE' where key = 'PDF2GRUP'")
    .run();
  for (const field of ["item.indexedKey", "attachment.indexedKey"]) {
    const { exit } = await runEffect(
      collectQuery(ANNOTATIONS, {
        libraries: [
          { ...SCENARIO_LIBRARIES.personal, groupID: 9 },
          { ...SCENARIO_LIBRARIES.group, groupID: 10 },
        ],
        filter: '["ANN2HGHT", "ANN2GRUP"].contains(key)',
        fields: [field, "attachment.key"],
        sort: [{ field, direction: "asc" }],
      }),
      { client: scenario.db },
    );
    if (exit._tag === "Failure") throw Cause.squash(exit.cause);
    expect(exit.value.rows!.map((row) => row.indexedKey)).toEqual([
      "ANN2GRUPg10",
      "ANN2HGHTg9",
    ]);
    expect(exit.value.rows!.map((row) => row.values[field])).toEqual(
      field === "item.indexedKey"
        ? ["ART2FULLg10", "ART2FULLg9"]
        : ["PDF2LIVEg10", "PDF2LIVEg9"],
    );
  }
});

it("reads file types through Relation Lists and Annotation parents", async () => {
  const items = await runEffect(
    collectQuery(ITEMS, {
      libraries: [SCENARIO_LIBRARIES.personal],
      filter: 'attachments.filter(value.fileType == "web").length > 0',
      fields: ["attachments[].fileType", "annotations[].attachment.fileType"],
    }),
    { client: scenario.db },
  );
  if (items.exit._tag === "Failure") throw Cause.squash(items.exit.cause);
  expect(items.exit.value.rows).toHaveLength(1);
  expect(items.exit.value.rows![0]!.values["attachments[].fileType"]).toEqual([
    "pdf",
    "pdf",
    "web",
    "web",
  ]);
  expect(
    items.exit.value.rows![0]!.values["annotations[].attachment.fileType"],
  ).toEqual(Array(12).fill("pdf"));
  const annotations = await runEffect(
    collectQuery(ANNOTATIONS, {
      libraries: [SCENARIO_LIBRARIES.group],
      filter: 'attachment.fileType == "pdf"',
      fields: ["attachment.fileType"],
      group: "attachment.fileType",
    }),
    { client: scenario.db },
  );
  if (annotations.exit._tag === "Failure")
    throw Cause.squash(annotations.exit.cause);
  expect(annotations.exit.value.groups).toMatchObject([
    {
      value: "pdf",
      count: 1,
      rows: [{ values: { "attachment.fileType": "pdf" } }],
    },
  ]);
});

it("groups papers by each tag name across two Libraries, with overlapping counts and a null group", async () => {
  const { exit } = await runEffect(
    collectQuery(ITEMS, {
      libraries: [SCENARIO_LIBRARIES.personal, SCENARIO_LIBRARIES.group],
      group: "tags[].name",
      fields: [],
      sort: [],
      limit: 2,
    }),
    { client: scenario.db },
  );
  if (exit._tag === "Failure") throw Cause.squash(exit.cause);
  expect(
    exit.value.groups!.map(({ value, count, rows }) => [
      value,
      count,
      rows.map((row) => row.indexedKey),
    ]),
  ).toEqual([
    ["100%_raw\\path", 1, ["UNI2CDE2"]],
    ["eclair", 1, ["UNI2CDE2"]],
    ["Éclair", 1, ["UNI2CDE2"]],
    ["group-only", 1, ["GRP2BK22g4815"]],
    ["methods", 2, ["ALS2CNFL", "ART2FULL"]],
    ["tie", 3, ["TIE2AAAA", "TIE2BBBB"]],
    ["to-read", 3, ["ART2FULL", "ART2FULLg4815"]],
    ["To-Read", 1, ["ART2FULL"]],
    [null, 4, ["CHP2YEAR", "CNF2TEXT"]],
  ]);
  expect(exit.value).toMatchObject({
    totalCount: 13,
    returnedCount: 13,
    truncated: true,
  });
});

it("puts a paper in a file-type group once, however many files of that type it has", async () => {
  const { exit } = await runEffect(
    collectQuery(ITEMS, {
      libraries: [SCENARIO_LIBRARIES.personal, SCENARIO_LIBRARIES.group],
      group: "attachments[].fileType",
      fields: ["attachments[].fileType"],
      sort: [],
      limit: null,
    }),
    { client: scenario.db },
  );
  if (exit._tag === "Failure") throw Cause.squash(exit.cause);
  expect(
    exit.value.groups!.map(({ value, count, rows }) => [
      value,
      count,
      rows.length,
    ]),
  ).toEqual([
    ["pdf", 3, 3],
    ["web", 1, 1],
    [null, 10, 10],
  ]);
  expect(exit.value.groups![0]!.rows.map((row) => row.indexedKey)).toEqual([
    "ART2FULL",
    "ART2FULLg4815",
    "PDF2SOLO",
  ]);
  expect(exit.value.groups![1]!.rows[0]!.values).toEqual({
    "attachments[].fileType": ["pdf", "pdf", "web", "web"],
  });
  expect(exit.value).toMatchObject({
    totalCount: 13,
    returnedCount: 14,
    truncated: false,
  });
});

const DATASETS = {
  items: ITEMS,
  attachments: ATTACHMENTS,
  annotations: ANNOTATIONS,
};

it.each([
  {
    dataset: "items",
    group: "collections[]",
    groups: [
      ["Methods", 1],
      ["Teaching/Methods", 1],
      ["Thesis", 1],
      ["Thesis/Methods", 2],
      [null, 9],
    ],
    totalCount: 13,
  },
  {
    dataset: "attachments",
    group: "tags[]",
    groups: [
      ["attachment-method", 1],
      [null, 5],
    ],
    totalCount: 6,
  },
  {
    dataset: "attachments",
    group: "item.collections[]",
    groups: [
      ["Thesis/Methods", 4],
      [null, 2],
    ],
    totalCount: 6,
  },
  {
    dataset: "annotations",
    group: "item.tags[].name",
    groups: [
      ["methods", 12],
      ["to-read", 13],
      ["To-Read", 12],
      [null, 1],
    ],
    totalCount: 14,
  },
  {
    dataset: "annotations",
    group: "tags[]",
    groups: [
      ["method", 9],
      [null, 5],
    ],
    totalCount: 14,
  },
] as const)(
  "groups the records of $dataset by the element path $group",
  async ({ dataset, group, groups, totalCount }) => {
    const { exit } = await runEffect(
      collectQuery(DATASETS[dataset], {
        libraries: [SCENARIO_LIBRARIES.personal, SCENARIO_LIBRARIES.group],
        group,
        fields: [],
        limit: 1,
      }),
      { client: scenario.db },
    );
    if (exit._tag === "Failure") throw Cause.squash(exit.cause);
    expect(
      exit.value.groups!.map(({ value, count }) => [value, count]),
    ).toEqual(groups);
    expect(exit.value.totalCount).toBe(totalCount);
    expect(exit.value.returnedCount).toBe(groups.length);
  },
);

const TAG_FIELDS = ["group='tags[].name'", "group='tags[].type'"];
it.each([
  { dataset: "items", group: "tags", hint: "<field>", suggestions: TAG_FIELDS },
  {
    dataset: "attachments",
    group: "tags",
    hint: "group='tags[]'",
    suggestions: ["group='tags[]'"],
  },
  {
    dataset: "items",
    group: "collections",
    hint: "group='collections[]'",
    suggestions: ["group='collections[]'"],
  },
  {
    dataset: "attachments",
    group: "item.collections",
    hint: "group='item.collections[]'",
    suggestions: ["group='item.collections[]'"],
  },
  {
    dataset: "annotations",
    group: "item.tags",
    hint: "<field>",
    suggestions: ["group='item.tags[].name'", "group='item.tags[].type'"],
  },
  {
    dataset: "items",
    group: "tags[]",
    hint: "<field>",
    suggestions: TAG_FIELDS,
  },
] as const)(
  "rejects the $dataset group path $group and names its element path",
  async ({ dataset, group, hint, suggestions }) => {
    const { exit } = await runEffect(
      collectQuery(DATASETS[dataset], { libraries: [], group }),
    );
    if (exit._tag !== "Failure") throw new Error("Expected a request Fault");
    const error = Cause.findErrorOption(exit.cause);
    if (error._tag === "None") throw Cause.squash(exit.cause);
    expect(error.value).toMatchObject({
      code: "invalid-group",
      location: { argument: "group" },
      diagnostic: { suggestions },
    });
    if (!isItemQueryError(error.value))
      throw new Error("Expected an ItemQueryError");
    expect(error.value.diagnostic.hint).toContain(hint);
  },
);

it("names a field of each element for a Relation List of records", async () => {
  const { exit } = await runEffect(
    collectQuery(ITEMS, { libraries: [], group: "attachments" }),
  );
  if (exit._tag !== "Failure") throw new Error("Expected a request Fault");
  const error = Cause.findErrorOption(exit.cause);
  if (error._tag === "None") throw Cause.squash(exit.cause);
  expect(error.value).toMatchObject({ code: "invalid-group" });
  if (!isItemQueryError(error.value))
    throw new Error("Expected an ItemQueryError");
  const { diagnostic } = error.value;
  expect(diagnostic.hint).toContain("group='attachments[].<field>'");
  expect(diagnostic.suggestions).toContain("group='attachments[].fileType'");
  expect(diagnostic.suggestions).toContain("group='attachments[].contentType'");
});

it("rejects a group path with two [] and names the one-[] rule", async () => {
  const { exit } = await runEffect(
    collectQuery(ITEMS, { libraries: [], group: "attachments[].tags[]" }),
  );
  if (exit._tag !== "Failure") throw new Error("Expected a request Fault");
  const error = Cause.findErrorOption(exit.cause);
  if (error._tag === "None") throw Cause.squash(exit.cause);
  expect(error.value).toMatchObject({
    code: "invalid-group",
    diagnostic: { found: "2 []", expected: ["one []"] },
  });
});

it.each([
  [3_000, 6, false],
  [4_000, 8, false],
  [4_001, 8, true],
  [10_000, 8, true],
] as const)(
  "bounds Relation List candidate statements with %i elements on one paper",
  async (count, pages, scans) => {
    using scenario = openScenarioDatabase(connectClient);
    seedBulkLibrary(scenario.sqlite, count);
    seedBulkAttachments(scenario.sqlite, count);
    seedBulkAnnotations(scenario.sqlite, count);
    scenario.sqlite.exec(`
    update itemAttachments set parentItemID = (select itemID from items where key = 'BLK22222')
    where itemID in (select itemID from items where libraryID = 3);
    insert into itemTags (itemID, tagID, type)
    select itemID, (select tagID from tags where name = 'bulk'), 0
    from items where libraryID = 3 and key != 'BULKPDF2' and itemTypeID in
      (select itemTypeID from itemTypesCombined where typeName in ('attachment', 'annotation'));
  `);
    for (const [dataset, relation, key] of [
      [ITEMS, "annotations", "BLK22222g2718"],
      [ITEMS, "attachments", "BLK22222g2718"],
      [ATTACHMENTS, "annotations", "BULKPDF2g2718"],
    ] as const) {
      const query = collectQuery(dataset, {
        libraries: [BULK_LIBRARY],
        fields: [],
        sort: [],
        filter: `${relation}.filter(value.tags.contains("bulk")).length > 0`,
      });
      const actual = await runEffect(query, { client: scenario.db });
      const scan = await runEffect(query, {
        client: scenario.db,
        tuning: { forceScan: true },
      });
      if (actual.exit._tag === "Failure") throw Cause.squash(actual.exit.cause);
      expect(actual.exit.value.rows!.map((row) => row.indexedKey)).toEqual([
        key,
      ]);
      expect(actual.exit).toEqual(scan.exit);
      const readers = actual.events.flatMap((event) =>
        event.type === "statement" &&
        event.statement.reader.endsWith("candidate-set")
          ? [event.statement.reader]
          : [],
      );
      expect(
        readers.filter((reader) => reader === "relation-candidate-set"),
      ).toHaveLength(pages);
      expect(readers.length).toBeLessThanOrEqual(
        3 * PRODUCTION_TUNING.relationPageBudget,
      );
      expect(
        actual.events.some(
          (event) =>
            event.type === "statement" &&
            event.statement.reader.endsWith("scan-page"),
        ),
      ).toBe(scans);
    }
  },
  20_000,
);

it.each([
  ['notes.filter(value.title == "Child note").length > 0', ["ART2FULL"]],
  ['notes.filter(value.title == "Trashed note").length > 0', []],
  [
    'notes.filter(value.item.title == "Group Copy of Exact Matching").length > 0',
    ["ART2FULLg4815"],
  ],
  [
    'notes.filter(value.dateAdded < date("2020-03-17")).length > 0',
    ["ART2FULL"],
  ],
])("filters Items by their Child Notes with %s", async (filter, keys) => {
  using scenario = openScenarioDatabase(connectClient, { annotations: true });
  const { exit } = await runEffect(
    collectQuery(ITEMS, {
      libraries: [SCENARIO_LIBRARIES.personal, SCENARIO_LIBRARIES.group],
      filter,
      fields: [],
      sort: [],
    }),
    { client: scenario.db },
  );
  if (exit._tag === "Failure") throw Cause.squash(exit.cause);
  expect(exit.value.rows!.map((row) => row.indexedKey)).toEqual(keys);
});

it("reports an unknown Child Note field as a typed Fault", async () => {
  using scenario = openScenarioDatabase(connectClient, { annotations: true });
  const { exit } = await runEffect(
    collectQuery(ITEMS, {
      libraries: [SCENARIO_LIBRARIES.personal],
      filter: 'notes.filter(value.titel == "Child note").length > 0',
      fields: [],
    }),
    { client: scenario.db },
  );
  if (exit._tag !== "Failure") throw new Error("the query did not fail.");
  expect(Cause.squash(exit.cause)).toMatchObject({
    code: "unknown-property",
  });
});

it("lists the live Child Notes of each Item, without trashed notes", async () => {
  using scenario = openScenarioDatabase(connectClient, { annotations: true });
  const { exit } = await runEffect(
    collectQuery(ITEMS, {
      libraries: [SCENARIO_LIBRARIES.personal, SCENARIO_LIBRARIES.group],
      filter: "notes.length > 0",
      fields: ["notes", "notes[].title"],
      sort: [],
    }),
    { client: scenario.db },
  );
  if (exit._tag === "Failure") throw Cause.squash(exit.cause);
  expect(exit.value.rows!.map((row) => [row.indexedKey, row.values])).toEqual([
    [
      "ART2FULL",
      {
        notes: [{ indexedKey: "NTE2CHLD", title: "Child note" }],
        "notes[].title": ["Child note"],
      },
    ],
    [
      "ART2FULLg4815",
      {
        notes: [{ indexedKey: "NTE2GRUPg4815", title: "Group reading note" }],
        "notes[].title": ["Group reading note"],
      },
    ],
  ]);
});
