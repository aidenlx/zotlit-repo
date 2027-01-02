import { Cause, Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  openScenarioDatabase,
  SCENARIO_LIBRARIES,
} from "@zotlit/db-testing/scenario";
import type { ScenarioDatabase } from "@zotlit/db-testing/scenario";
import { connectClient } from "@zotlit/db/client/node";
import type { NodeDatabaseClient } from "@zotlit/db/client/node";

import { ANNOTATION_SCENARIO_QUERIES } from "./__fixtures__/annotation-scenario-queries.ts";
import type { RunOptions } from "./__fixtures__/test-helpers.ts";
import { runEffect } from "./__fixtures__/test-helpers.ts";
import { isItemQueryError } from "./error.ts";
import type { ItemQueryRequest } from "./index.ts";
import {
  ANNOTATIONS,
  ATTACHMENTS,
  AttachmentFileResolver,
  collectQuery,
  consumeQuery,
} from "./index.ts";
import { ItemQueryScheduler } from "./scheduler.ts";

const wire = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

let scenario: ScenarioDatabase<NodeDatabaseClient>;
beforeAll(() => {
  scenario = openScenarioDatabase(connectClient, { annotations: true });
});
afterAll(() => scenario.close());

const standaloneRows = async (filter: string, fields: readonly string[]) => {
  using standalone = openScenarioDatabase(connectClient, { annotations: true });
  standalone.sqlite.exec(
    "update items set key = 'PDF2FREE' where key = 'PDF2SOLO'",
  );
  const { exit } = await runEffect(
    collectQuery(ANNOTATIONS, {
      libraries: [SCENARIO_LIBRARIES.personal],
      context: { attachment: "PDF2FREE" },
      filter: `attachment == this.attachment && ${filter}`,
      fields,
    }).pipe(
      Effect.provideService(AttachmentFileResolver, ({ key }) =>
        Effect.succeed({ path: `/files/${key}.pdf`, exists: true }),
      ),
    ),
    { client: standalone.db },
  );
  if (exit._tag === "Failure") throw new Error(String(exit.cause));
  return exit.value.rows;
};

it("filters a standalone PDF's annotations without inventing a parent paper", async () => {
  expect(
    await standaloneRows('tags.contains("method")', [
      "colorName",
      "attachment.title",
      "item.title",
    ]),
  ).toStrictEqual([
    {
      indexedKey: "ANN2SOLO",
      attachmentIndexedKey: "PDF2FREE",
      values: {
        colorName: "yellow",
        "attachment.title": "standaloneAttachment",
        "item.title": null,
      },
    },
  ]);
});

it("finds the file of a standalone PDF", async () => {
  expect(
    await standaloneRows(
      "attachment.exists == true && attachment.path != null",
      ["attachment.path"],
    ),
  ).toMatchObject([
    {
      indexedKey: "ANN2SOLO",
      values: { "attachment.path": "/files/PDF2FREE.pdf" },
    },
  ]);
});

it("filters on the annotations of a standalone PDF", async () => {
  expect(
    await standaloneRows(
      'attachment.annotations.filter(value.type == "highlight" && value.item == null).length == 1',
      ["type"],
    ),
  ).toMatchObject([{ indexedKey: "ANN2SOLO", values: { type: "highlight" } }]);
});

it("projects every parent creator and Annotation Tag with []", async () => {
  const { exit } = await runEffect(
    collectQuery(ANNOTATIONS, {
      libraries: [SCENARIO_LIBRARIES.personal],
      filter: 'attachment.indexedKey == "PDF2LIVE" && type == "underline"',
      fields: ["item.creators[].fullName", "tags[]"],
    }),
    { client: scenario.db },
  );
  if (exit._tag === "Failure") throw new Error(String(exit.cause));
  expect(exit.value.rows!).toEqual([
    {
      indexedKey: "ANN2UNDR",
      attachmentIndexedKey: "PDF2LIVE",
      itemIndexedKey: "ART2FULL",
      values: {
        "item.creators[].fullName": [
          "Ada Lovelace",
          "World Health Organization",
        ],
        "tags[]": ["method"],
      },
    },
  ]);
});

it("returns the reading record of one Item, with three identities and default fields", async () => {
  const { exit } = await runEffect(
    collectQuery(ANNOTATIONS, {
      libraries: [SCENARIO_LIBRARIES.personal],
      filter: 'item.indexedKey == "ART2FULL"',
    }),
    { client: scenario.db },
  );
  if (exit._tag === "Failure") throw new Error(String(exit.cause));
  expect(exit.value.returnedCount).toBe(12);
  expect(exit.value.rows!.map((row) => row.indexedKey)).toEqual([
    "ANN2LINK",
    "ANN2BAD2",
    "ANL2IMAG",
    "ANL2INK2",
    "ANL2UNDR",
    "ANL2TEXT",
    "ANN2HGHT",
    "ANN2NOTE",
    "ANN2IMAG",
    "ANN2INK2",
    "ANN2UNDR",
    "ANN2TEXT",
  ]);
  expect(new Set(exit.value.rows!.map((row) => row.values.type))).toEqual(
    new Set(["highlight", "underline", "note", "image", "ink", "text"]),
  );
  expect(exit.value.rows![2]?.values.colorName).toBeNull();
  expect(exit.value.rows![10]).toMatchObject({
    indexedKey: "ANN2UNDR",
    attachmentIndexedKey: "PDF2LIVE",
    itemIndexedKey: "ART2FULL",
    values: {
      type: "underline",
      text: "A <i>formatted</i> excerpt",
      comment: "<b>Comment</b>",
      colorName: "yellow",
      pageIndex: 0,
      tags: ["method"],
      "item.title": "Exact Matching in Literature Review",
      attachment: {
        indexedKey: "PDF2LIVE",
        title: "Full Text PDF",
        linkMode: "imported_file",
      },
    },
  });
  expect(exit.value.rows![1]?.values.pageIndex).toBeNull();
  for (const row of exit.value.rows!)
    expect(row.values).not.toHaveProperty("position");
});

it("filters and projects the Library selector of Annotations with the same bare key", async () => {
  using scenario = openScenarioDatabase(connectClient, { annotations: true });
  scenario.sqlite
    .prepare(
      "update items set key = 'ANN2HGHT' where key = 'ANN2GRUP' and libraryID = ?",
    )
    .run(SCENARIO_LIBRARIES.group.libraryID);
  const request = {
    libraries: [SCENARIO_LIBRARIES.personal, SCENARIO_LIBRARIES.group],
    fields: ["library", "item.library"],
    sort: [],
  };
  const query = async (filter?: string) => {
    const { exit } = await runEffect(
      collectQuery(ANNOTATIONS, { ...request, ...(filter && { filter }) }),
      { client: scenario.db },
    );
    if (exit._tag === "Failure") throw new Error(String(exit.cause));
    return exit.value.rows!;
  };
  for (const [filter, expected] of [
    ['indexedKey == "ANN2HGHT"', ["ANN2HGHT"]],
    ['indexedKey == "ANN2HGHTg4815"', ["ANN2HGHTg4815"]],
    ['key == "ANN2HGHT"', ["ANN2HGHT", "ANN2HGHTg4815"]],
  ] as const) {
    const selected = await query(filter);
    expect(selected.map((row) => row.indexedKey)).toEqual(expected);
    const { exit } = await runEffect(
      collectQuery(ANNOTATIONS, { ...request, filter }),
      { client: scenario.db, tuning: { forceScan: true } },
    );
    if (exit._tag === "Failure") throw new Error(String(exit.cause));
    expect(exit.value.rows!).toEqual(selected);
  }
  const rows = await query();
  expect(rows.find((row) => row.indexedKey === "ANN2HGHT")?.values).toEqual({
    library: "personal",
    "item.library": "personal",
  });
  expect(
    rows.find((row) => row.indexedKey === "ANN2HGHTg4815")?.values,
  ).toEqual({ library: "group:4815", "item.library": "group:4815" });
  const personalRows = await query('library == "personal"');
  expect(rows).toHaveLength(14);
  expect(personalRows).toHaveLength(13);
  expect(new Set(personalRows.map((row) => row.values.library))).toEqual(
    new Set(["personal"]),
  );
  for (const filter of ['library != "personal"', 'library == "group:4815"']) {
    expect(await query(filter)).toEqual([
      {
        indexedKey: "ANN2HGHTg4815",
        attachmentIndexedKey: "PDF2GRUPg4815",
        itemIndexedKey: "ART2FULLg4815",
        values: { library: "group:4815", "item.library": "group:4815" },
      },
    ]);
  }
});

it("projects each PDF position kind and preserves an unknown stored position", async () => {
  const { exit } = await runEffect(
    collectQuery(ANNOTATIONS, {
      libraries: [SCENARIO_LIBRARIES.personal],
      filter: '["PDF2LIVE", "PDF2LINK"].contains(attachment.indexedKey)',
      fields: ["position"],
      limit: null,
    }),
    { client: scenario.db },
  );
  if (exit._tag === "Failure") throw new Error(String(exit.cause));
  const positions = Object.fromEntries(
    exit.value.rows!.map((row) => [row.indexedKey, row.values.position]),
  );

  expect(positions).toMatchObject({
    ANN2IMAG: {
      kind: "pdf-rects",
      pageIndex: 0,
      rects: [[0, 0, 1, 1]],
    },
    ANN2INK2: {
      kind: "pdf-ink",
      pageIndex: 0,
      width: 2,
      paths: [[0, 0, 1, 1]],
    },
    ANN2TEXT: {
      kind: "pdf-text",
      pageIndex: 0,
      rects: [[0, 0, 1, 1]],
      fontSize: 12,
      rotation: 0,
    },
    ANN2BAD2: { kind: "unknown", raw: "invalid JSON" },
  });
});

it("limits all Libraries as one set and projects only identities for fields=[]", async () => {
  const request = {
    libraries: [SCENARIO_LIBRARIES.personal, SCENARIO_LIBRARIES.group],
    fields: [],
    limit: 2,
  };
  const found = await runEffect(collectQuery(ANNOTATIONS, request), {
    client: scenario.db,
    tuning: { scanPageSize: 2, hydrateChunkSize: 1 },
  });
  if (found.exit._tag === "Failure") throw new Error(String(found.exit.cause));
  expect(found.exit.value).toMatchObject({
    returnedCount: 2,
    truncated: true,
    rows: [
      {
        indexedKey: "ANN2GRUPg4815",
        attachmentIndexedKey: "PDF2GRUPg4815",
        itemIndexedKey: "ART2FULLg4815",
        values: {},
      },
      {
        indexedKey: "ANN2LINK",
        attachmentIndexedKey: "PDF2LINK",
        itemIndexedKey: "ART2FULL",
        values: {},
      },
    ],
  });
  const scanned = await runEffect(collectQuery(ANNOTATIONS, request), {
    client: scenario.db,
    tuning: { forceScan: true },
  });
  expect(scanned.exit).toEqual(found.exit);
});

it("combines Annotation fields with parent dates, Tags, and projections", async () => {
  const { exit } = await runEffect(
    collectQuery(ANNOTATIONS, {
      libraries: [SCENARIO_LIBRARIES.personal],
      filter:
        'type == "underline" && tags.contains("method") && item.title.contains("Exact Matching") && item.date.year == 2020',
      fields: ["item.title", "item.date.year", "item.tags"],
      sort: [{ field: "pageIndex", direction: "asc" }],
    }),
    { client: scenario.db },
  );
  if (exit._tag === "Failure") throw new Error(String(exit.cause));
  expect(exit.value.rows!.map((row) => row.indexedKey)).toEqual(["ANN2UNDR"]);
  expect(exit.value.rows![0]?.values["item.date.year"]).toBe(2020);
});

it.each([
  {
    name: "title",
    asc: ["PDF2LIVE", "PDF2GRUPg4815", "PDF2LINK", "PDF2SOLO"],
    desc: ["PDF2SOLO", "PDF2LINK", "PDF2GRUPg4815", "PDF2LIVE"],
  },
  {
    name: "fileType",
    asc: ["PDF2GRUPg4815", "PDF2LINK", "PDF2LIVE", "PDF2SOLO"],
    desc: ["PDF2GRUPg4815", "PDF2LINK", "PDF2LIVE", "PDF2SOLO"],
  },
  {
    name: "dateAdded",
    asc: ["PDF2LIVE", "PDF2GRUPg4815", "PDF2LINK", "PDF2SOLO"],
    desc: ["PDF2GRUPg4815", "PDF2LINK", "PDF2SOLO", "PDF2LIVE"],
  },
])(
  "orders Annotations by the parent Attachment $name as Attachment Query orders their Attachments",
  async ({ name, ...expected }) => {
    const libraries = Object.values(SCENARIO_LIBRARIES);
    for (const direction of ["asc", "desc"] as const) {
      const annotations = await runEffect(
        collectQuery(ANNOTATIONS, {
          libraries,
          fields: ["attachment.indexedKey"],
          sort: [
            { field: `attachment.${name}`, direction },
            { field: "attachment.indexedKey", direction: "asc" },
          ],
        }),
        { client: scenario.db },
      );
      const attachments = await runEffect(
        collectQuery(ATTACHMENTS, {
          libraries,
          filter: "annotations.length > 0",
          fields: [],
          sort: [
            { field: name, direction },
            { field: "indexedKey", direction: "asc" },
          ],
        }),
        { client: scenario.db },
      );
      if (annotations.exit._tag === "Failure")
        throw new Error(String(annotations.exit.cause));
      if (attachments.exit._tag === "Failure")
        throw new Error(String(attachments.exit.cause));
      const parents = annotations.exit.value.rows!.map(
        (row) => row.values["attachment.indexedKey"],
      );
      expect(
        parents.filter((key, index) => key !== parents[index - 1]),
      ).toEqual(expected[direction]);
      expect(attachments.exit.value.rows!.map((row) => row.indexedKey)).toEqual(
        expected[direction],
      );
    }
  },
);

it("reads parent custom fields, relations, timestamps and identities through their Item semantics", async () => {
  const { exit } = await runEffect(
    collectQuery(ANNOTATIONS, {
      libraries: [SCENARIO_LIBRARIES.personal],
      filter:
        'item.indexedKey == "ART2FULL" && item.custom["review.status"] == "done" && item.mood == "calm" && item.tags.contains("methods") && item.collections.within("Thesis") && item.dateModified.year == 2024',
      fields: [
        "item.indexedKey",
        'item.custom["review.status"]',
        "item.creators[0].family",
        "item.tags[0].name",
        "item.dateModified",
      ],
      limit: 1,
    }),
    { client: scenario.db },
  );
  if (exit._tag === "Failure") throw new Error(String(exit.cause));
  expect(exit.value.returnedCount).toBe(1);
  expect(exit.value.rows![0]?.values).toMatchObject({
    "item.indexedKey": "ART2FULL",
    'item.custom["review.status"]': "done",
    "item.creators[0].family": "Lovelace",
  });
  expect(
    JSON.parse(
      JSON.stringify(exit.value.rows![0]?.values["item.dateModified"]),
    ),
  ).toBe("2024-06-01T10:00:00Z");
});

{
  describe.runIf(process.env.ZOTLIT_SCENARIO_LAYOUT !== "lowest")(
    "Annotation parity with the forced scan",
    () => {
      const libraries = [SCENARIO_LIBRARIES.personal, SCENARIO_LIBRARIES.group];
      it.each(ANNOTATION_SCENARIO_QUERIES)("request %# %j", async (request) => {
        const run = async (tuning: RunOptions["tuning"]) => {
          const { exit } = await runEffect(
            collectQuery(ANNOTATIONS, { ...request, libraries }),
            {
              client: scenario.db,
              tuning,
              scheduler: new ItemQueryScheduler({ budgetMs: Infinity }),
            },
          );
          if (exit._tag === "Success") return wire({ result: exit.value });
          const failure = Cause.findErrorOption(exit.cause);
          if (failure._tag === "None") throw new Error(String(exit.cause));
          return wire({
            failure: Object.assign({}, failure.value, {
              message: failure.value.message,
            }),
          });
        };
        const expected = await run({ forceScan: true });
        for (const tuning of [
          {},
          { capRatio: 1 },
          { capRatio: 0 },
          { capRatio: 0.1 },
          { capRatio: 1, scanPageSize: 3, hydrateChunkSize: 2 },
          { scanPageSize: 1, hydrateChunkSize: 1, mergeStepSize: 1 },
        ]) {
          expect({
            request,
            libraries,
            tuning,
            outcome: await run(tuning),
          }).toEqual({ request, libraries, tuning, outcome: expected });
        }
      });
    },
  );
}

it("reads the tag family of hasTag from candidate sets, the attachment of the annotation included, and scans no page", async () => {
  const { exit, events } = await runEffect(
    collectQuery(ANNOTATIONS, {
      libraries: [SCENARIO_LIBRARIES.personal],
      filter: 'hasTag("attachment-method")',
      fields: [],
    }),
    { client: scenario.db, tuning: { capRatio: 1 } },
  );
  if (exit._tag === "Failure") throw new Error(String(exit.cause));
  const readers = new Set(
    events.flatMap((event) =>
      event.type === "statement" ? [event.statement.reader] : [],
    ),
  );
  expect({
    rows: exit.value.rows!.map((row) => row.indexedKey).toSorted(),
    parent: readers.has("parent-child-candidate-set"),
    scan: readers.has("annotation-scan-page"),
  }).toEqual({
    rows: [
      "ANL2IMAG",
      "ANL2INK2",
      "ANL2TEXT",
      "ANL2UNDR",
      "ANN2BAD2",
      "ANN2LINK",
    ],
    parent: true,
    scan: false,
  });
});

it.each(["asc", "desc"] as const)(
  "keeps missing pages last and uses Sort Index then Indexed Key for a %s page sort",
  async (direction) => {
    const { exit } = await runEffect(
      collectQuery(ANNOTATIONS, {
        libraries: [SCENARIO_LIBRARIES.personal],
        filter: '["PDF2LIVE", "PDF2LINK"].contains(attachment.indexedKey)',
        fields: [],
        sort: [{ field: "pageIndex", direction }],
      }),
      { client: scenario.db },
    );
    if (exit._tag === "Failure") throw new Error(String(exit.cause));
    expect(exit.value.rows!.map((row) => row.indexedKey)).toEqual([
      "ANN2HGHT",
      "ANN2LINK",
      "ANN2NOTE",
      "ANL2IMAG",
      "ANN2IMAG",
      "ANL2INK2",
      "ANN2INK2",
      "ANL2UNDR",
      "ANN2UNDR",
      "ANL2TEXT",
      "ANN2TEXT",
      "ANN2BAD2",
    ]);
  },
);

it("reports a never-true comparison before returning an empty Annotation result", async () => {
  const { exit } = await runEffect(
    collectQuery(ANNOTATIONS, {
      libraries: [SCENARIO_LIBRARIES.personal],
      filter: 'tags == "figure"',
    }),
    { client: scenario.db },
  );
  if (exit._tag === "Failure") throw new Error(String(exit.cause));
  expect(exit.value).toMatchObject({
    returnedCount: 0,
    rows: [],
    warnings: [
      {
        code: "never-true",
        severity: "warning",
        suggestions: ['tags.contains("figure")'],
      },
    ],
  });
});

it("corrects a dotted parent custom field with the source spelling and item prefix", async () => {
  const filter = 'item.review.status == "done"';
  const { exit } = await runEffect(
    collectQuery(ANNOTATIONS, {
      libraries: [SCENARIO_LIBRARIES.personal],
      filter,
    }),
    { client: scenario.db },
  );
  if (exit._tag !== "Failure") throw new Error("Expected failure");
  const error = Cause.squash(exit.cause);
  if (!isItemQueryError(error)) throw error;
  expect(error.fault).toMatchObject({
    kind: "unknown",
    role: "custom-field",
    name: "review.status",
    dotted: true,
  });
  expect(error.diagnostic).toMatchObject({
    code: "unknown-field",
    excerpt: { at: "item.review.status" },
    suggestions: ['item.custom["review.status"]'],
  });
});

it("warns on definite cross-type inequality while preserving every evaluated match", async () => {
  const request = { libraries: [SCENARIO_LIBRARIES.personal], fields: [] };
  const all = await runEffect(collectQuery(ANNOTATIONS, request), {
    client: scenario.db,
  });
  const comparison = await runEffect(
    collectQuery(ANNOTATIONS, { ...request, filter: 'tags != "figure"' }),
    { client: scenario.db },
  );
  if (all.exit._tag === "Failure" || comparison.exit._tag === "Failure")
    throw new Error("Expected success");
  expect(all.exit.value.rows!).toHaveLength(13);
  expect(comparison.exit.value.rows!).toEqual(all.exit.value.rows!);
  expect(comparison.exit.value.warnings).toMatchObject([
    { code: "always-true", suggestions: ['!tags.contains("figure")'] },
  ]);
});

async function passReaders(
  request: Omit<ItemQueryRequest, "libraries">,
  resolve: (key: string) => void = () => {},
) {
  const scan: string[] = [];
  const projection: string[] = [];
  let projecting = false;
  const { exit } = await runEffect(
    Effect.provideService(
      consumeQuery(
        ANNOTATIONS,
        { libraries: [SCENARIO_LIBRARIES.personal], ...request },
        () =>
          Effect.sync(() => {
            projecting = true;
            return { write: () => Effect.void, end: Effect.void };
          }),
      ),
      AttachmentFileResolver,
      (attachment) =>
        Effect.sync(() => {
          resolve(attachment.key);
          return { path: "/file.pdf", exists: true };
        }),
    ),
    {
      client: scenario.db,
      onEvent: (event) => {
        if (event.type !== "statement") return;
        const { reader } = event.statement;
        if (
          reader === "layout" ||
          reader === "field-vocabulary" ||
          reader === "max-item-id"
        )
          return;
        (projecting ? projection : scan).push(reader);
      },
    },
  );
  if (exit._tag === "Failure") throw new Error(String(exit.cause));
  return { scan, projection };
}

describe("the statements of each pass", () => {
  it("runs no hydrate statement in the scan pass of an unfiltered query in the default order", async () => {
    const { scan } = await passReaders({});
    expect(scan).toEqual(["annotation-scan-page"]);
  });

  it("loads the Annotation Tags and nothing else in the scan pass of a Tag filter", async () => {
    const { scan } = await passReaders({
      filter: 'tags.contains("method")',
      fields: [],
    });
    expect(scan).toEqual([
      "annotation-candidate-set",
      "annotation-universe-rows",
      "annotation-tags",
    ]);
  });

  it("loads the details of a text projection in the projection pass only", async () => {
    const { scan, projection } = await passReaders({ fields: ["text"] });
    expect(scan).toEqual(["annotation-scan-page"]);
    expect(projection).toEqual(["annotation-details"]);
  });

  it("loads the parent fields of a parent projection through the Item hydration", async () => {
    const { scan, projection } = await passReaders({ fields: ["item.title"] });
    expect(scan).toEqual(["annotation-scan-page"]);
    expect(projection).toEqual(["hydrate-chunk"]);
  });

  it("loads the Attachment title through the shared Attachment reader", async () => {
    const { projection } = await passReaders({ fields: ["attachment.title"] });
    expect(projection).toEqual(["attachment-details"]);
  });

  it("resolves the Attachment file of each returned row in the projection pass only", async () => {
    const resolved: string[] = [];
    const sorted = await passReaders(
      {
        fields: ["attachment.path"],
        sort: [{ field: "pageIndex", direction: "asc" }],
        limit: 2,
      },
      (key) => resolved.push(key),
    );
    expect(sorted.scan).toEqual(["annotation-scan-page", "annotation-details"]);
    expect(sorted.projection).toEqual(["attachment-details"]);
    expect(resolved).toHaveLength(2);
    const none: string[] = [];
    await passReaders({ fields: ["text"] }, (key) => none.push(key));
    expect(none).toEqual([]);
  });
});

it.each([
  ['indexedKey == "ANN2HGHT"', ["ANN2HGHT"]],
  ['indexedKey == "ANN2GRUPg4815"', ["ANN2GRUPg4815"]],
  [
    '["ANN2HGHT", "ANN2GRUPg4815"].contains(indexedKey)',
    ["ANN2GRUPg4815", "ANN2HGHT"],
  ],
  ['item.indexedKey == "ART2FULLg4815"', ["ANN2GRUPg4815"]],
  ['attachment.indexedKey == "PDF2GRUPg4815"', ["ANN2GRUPg4815"]],
  ['["ART2FULLg4815"].contains(item.indexedKey)', ["ANN2GRUPg4815"]],
  ['["PDF2GRUPg4815"].contains(attachment.indexedKey)', ["ANN2GRUPg4815"]],
] as const)(
  "selects Annotations across two Libraries with %s",
  async (filter, expected) => {
    for (const forceScan of [false, true]) {
      const { exit } = await runEffect(
        collectQuery(ANNOTATIONS, {
          libraries: [SCENARIO_LIBRARIES.personal, SCENARIO_LIBRARIES.group],
          filter,
          fields: [],
          sort: [],
        }),
        { client: scenario.db, tuning: { forceScan } },
      );
      if (exit._tag === "Failure") throw new Error(String(exit.cause));
      expect(exit.value.rows!.map((row) => row.indexedKey).toSorted()).toEqual(
        expected,
      );
      expect(exit.value.warnings).toEqual([]);
    }
  },
);
it.each(["indexedKey", "item.indexedKey", "attachment.indexedKey"])(
  "keeps Target Libraries and warns for %s selections",
  async (field) => {
    const key =
      field === "indexedKey"
        ? "ANN2GRUPg4815"
        : field === "item.indexedKey"
          ? "ART2FULLg4815"
          : "PDF2GRUPg4815";
    for (const matching of [false, true]) {
      const request = {
        libraries: [SCENARIO_LIBRARIES.personal],
        filter: `${field} == "${key}"${matching ? ' || indexedKey == "ANN2HGHT"' : ""}`,
        fields: [],
      };
      for (const forceScan of [false, true]) {
        const { exit } = await runEffect(collectQuery(ANNOTATIONS, request), {
          client: scenario.db,
          tuning: { forceScan },
        });
        if (exit._tag === "Failure") throw new Error(String(exit.cause));
        expect(exit.value.rows!.map((row) => row.indexedKey)).toEqual(
          matching ? ["ANN2HGHT"] : [],
        );
        expect(exit.value.warnings).toMatchObject([
          {
            code: "key-outside-target-libraries",
            found: key,
            expected: ["group:4815"],
            suggestions: ["library=personal,group:4815"],
          },
        ]);
      }
    }
  },
);

it.each(["indexedKey", "item.indexedKey", "attachment.indexedKey"])(
  "warns for a bare %s in a group-only list selection",
  async (field) => {
    const key =
      field === "indexedKey"
        ? "ANN2GRUP"
        : field === "item.indexedKey"
          ? "ART2FULL"
          : "PDF2GRUP";
    for (const forceScan of [false, true]) {
      const { exit } = await runEffect(
        collectQuery(ANNOTATIONS, {
          libraries: [SCENARIO_LIBRARIES.group],
          filter: `["${key}", "${key}g4815"].contains(${field})`,
          fields: [],
        }),
        { client: scenario.db, tuning: { forceScan } },
      );
      if (exit._tag === "Failure") throw new Error(String(exit.cause));
      expect(exit.value.rows!.map((row) => row.indexedKey)).toEqual([
        "ANN2GRUPg4815",
      ]);
      expect(exit.value.warnings).toMatchObject([
        {
          found: key,
          expected: ["personal"],
          suggestions: ["library=group:4815,personal"],
        },
      ]);
    }
  },
);

it("groups marks by a parent scalar with exact counts and the three most recent marks per paper", async () => {
  const { exit } = await runEffect(
    collectQuery(ANNOTATIONS, {
      libraries: [SCENARIO_LIBRARIES.personal, SCENARIO_LIBRARIES.group],
      group: "item.indexedKey",
      fields: [],
      limit: 3,
      sort: [{ field: "dateModified", direction: "desc" }],
    }),
    { client: scenario.db },
  );
  if (exit._tag === "Failure") throw new Error(String(exit.cause));
  expect(exit.value).toMatchObject({
    totalCount: 14,
    returnedCount: 5,
    truncated: true,
  });
  expect(
    exit.value.groups?.map(({ value, count, rows }) => [
      value,
      count,
      rows.map((row) => row.indexedKey),
    ]),
  ).toEqual([
    ["ART2FULL", 12, ["ANN2LINK", "ANN2BAD2", "ANN2NOTE"]],
    ["ART2FULLg4815", 1, ["ANN2GRUPg4815"]],
    [null, 1, ["ANN2SOLO"]],
  ]);
  expect(exit.value).not.toHaveProperty("rows");
});

it.each([
  { group: "item.citationKey", groups: [[null, 14]] },
  {
    group: "item.date.year",
    groups: [
      [2020, 13],
      [null, 1],
    ],
  },
  {
    group: 'item.custom["review.status"]',
    groups: [
      ["done", 12],
      [null, 2],
    ],
  },
  {
    group: "colorName",
    groups: [
      ["yellow", 10],
      [null, 4],
    ],
  },
  {
    group: "library",
    groups: [
      ["group:4815", 1],
      ["personal", 13],
    ],
  },
])(
  "groups Annotation scalar path $group without a limit",
  async ({ group, groups }) => {
    const { exit } = await runEffect(
      collectQuery(ANNOTATIONS, {
        libraries: [SCENARIO_LIBRARIES.personal, SCENARIO_LIBRARIES.group],
        group,
        fields: [group],
        limit: null,
      }),
      { client: scenario.db },
    );
    if (exit._tag === "Failure") throw new Error(String(exit.cause));
    expect(exit.value).toMatchObject({
      totalCount: 14,
      returnedCount: 14,
      truncated: false,
    });
    expect(
      exit.value.groups!.map(({ value, count, rows }) => [
        value,
        count,
        rows.length,
      ]),
    ).toEqual(groups.map(([value, count]) => [value, count, count]));
    for (const bucket of exit.value.groups!)
      for (const row of bucket.rows)
        expect(row.values[group]).toEqual(bucket.value);
  },
);

it.each(["tags", "item.tags[]", "item.tags", "attachment"])(
  "rejects an Annotation group path that is not scalar: %s",
  async (group) => {
    const { exit } = await runEffect(
      collectQuery(ANNOTATIONS, { libraries: [], group }),
    );
    if (exit._tag !== "Failure") throw new Error("Expected a request Fault");
    const error = Cause.findErrorOption(exit.cause);
    if (error._tag !== "Some" || !isItemQueryError(error.value))
      throw new Error(String(exit.cause));
    expect(error.value).toMatchObject({
      code: "invalid-group",
      location: { argument: "group" },
    });
    expect(error.value.diagnostic.report.join("\n")).toContain("scalar");
  },
);

const LINKED_MARKS = [
  "ANL2IMAG",
  "ANL2INK2",
  "ANL2TEXT",
  "ANL2UNDR",
  "ANN2BAD2",
  "ANN2LINK",
];
const PERSONAL_MARKS = [
  ...LINKED_MARKS,
  "ANN2HGHT",
  "ANN2IMAG",
  "ANN2INK2",
  "ANN2NOTE",
  "ANN2TEXT",
  "ANN2UNDR",
].toSorted();
const ALL_PERSONAL_MARKS = [...PERSONAL_MARKS, "ANN2SOLO"].toSorted();

it.each([
  ['attachment.item.collections.within("Thesis")', PERSONAL_MARKS],
  ['attachment.linkMode == "embedded_image"', LINKED_MARKS],
  ['attachment.key == "PDF2LINK"', LINKED_MARKS],
  ['attachment.indexedKey == "PDF2LINK"', LINKED_MARKS],
  ['attachment.title == "linkedAttachment"', LINKED_MARKS],
  ['attachment.contentType == "application/pdf"', ALL_PERSONAL_MARKS],
  ['attachment.fileType == "pdf"', ALL_PERSONAL_MARKS],
  ["attachment.path == null", ALL_PERSONAL_MARKS],
  ["attachment.exists == false", ALL_PERSONAL_MARKS],
  ['attachment.tags.contains("attachment-method")', LINKED_MARKS],
  ['attachment.library == "personal"', ALL_PERSONAL_MARKS],
  ["attachment.dateAdded == attachment.dateAdded", ALL_PERSONAL_MARKS],
  ["attachment.dateModified == attachment.dateModified", ALL_PERSONAL_MARKS],
  ["attachment.annotations.length > 0", ALL_PERSONAL_MARKS],
])(
  "keeps Annotation Parent Records outside Attachment Query: %s",
  async (filter, keys) => {
    using scenario = openScenarioDatabase(connectClient, { annotations: true });
    scenario.sqlite
      .prepare(
        "update itemAttachments set linkMode = 4 where itemID in (select itemID from items where key = 'PDF2LINK')",
      )
      .run();
    const query = collectQuery(ANNOTATIONS, {
      libraries: [SCENARIO_LIBRARIES.personal],
      filter,
      fields: [],
      sort: [],
    });
    const scan = await runEffect(query, {
      client: scenario.db,
      tuning: { forceScan: true },
    });
    if (scan.exit._tag === "Failure") throw new Error(String(scan.exit.cause));
    expect(
      scan.exit.value.rows!.map((row) => row.indexedKey).toSorted(),
    ).toEqual(keys);
    for (const tuning of [
      {},
      { capRatio: 1 },
      { capRatio: 0 },
      { capRatio: 0.1 },
      { capRatio: 1, scanPageSize: 3, hydrateChunkSize: 2 },
      { scanPageSize: 1, hydrateChunkSize: 1, mergeStepSize: 1 },
    ]) {
      const actual = await runEffect(query, { client: scenario.db, tuning });
      expect(actual.exit).toEqual(scan.exit);
    }
  },
);
