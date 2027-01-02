import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { isAbsolute } from "node:path";
import { describe, expect, expectTypeOf } from "vitest";

import { instruction } from "@zotlit/config/query-diagnostic";
import { decodeCorrection } from "@zotlit/item-query";
import { queryContext } from "@zotlit/item-query/query-context";
import { cliInput } from "@zotlit/obsidian-kit/worker/cli-input.ts";
import type { CliInput } from "@zotlit/obsidian-kit/worker/cli-input.ts";
import type {
  CliData,
  CliRejection,
} from "@zotlit/obsidian-kit/worker/cli-params.ts";
import {
  anyOf,
  arrayContaining,
  stringContaining,
} from "@zotlit/shared/__fixtures__/matchers";
import { DecodedQuery } from "@zotlit/zotero-reads/contract/query-codec.ts";

import { advice, checkedAdvice } from "./advice.ts";
import { diagnostic } from "./contract.ts";
import * as decode from "./decode.ts";
import { queryRejection } from "./recovery.ts";
import { serializeReply } from "./render.ts";

const desktopDecodeQuery = decode.queryDecoder(isAbsolute);

const answered =
  <T>(decoder: (params: CliInput) => Effect.Effect<T, CliRejection>) =>
  (params: CliData) =>
    decoder(cliInput(params)).pipe(
      Effect.catchTag("CliRejection", (rejection) => {
        const diagnostic = serializeReply(
          decode.rejectionDiagnostic(rejection),
        );
        const facts = [
          diagnostic.message,
          ...diagnostic.expected,
          ...diagnostic.report.slice(0, -1),
        ];
        expect(facts.filter(instruction)).toEqual([]);
        return Effect.succeed(diagnostic);
      }),
    );

const decodeQuery = answered(desktopDecodeQuery);

const acrossSeam = (query: DecodedQuery): DecodedQuery =>
  Schema.decodeUnknownSync(DecodedQuery)(
    JSON.parse(JSON.stringify(Schema.encodeSync(DecodedQuery)(query))),
  );
const decodeCancelArguments = answered(decode.decodeCancelArguments);
const decodeSchemaArguments = answered((params) =>
  decode.decodeSchemaArguments(params),
);

const rejected = (parameter: string) => ({
  code: "invalid-argument",
  hint: anyOf(String),
  details: { parameter },
});

it.effect(
  "checks the search and custom fields before replaying a Cloud correction",
  () =>
    Effect.gen(function* () {
      const request = yield* desktopDecodeQuery(cliInput({}));
      const valid = { ...request, fields: ["title"] };
      const replayed: DecodedQuery[] = [];
      yield* checkedAdvice(
        "cloud",
        advice(diagnostic("invalid-argument"), [
          {
            request: { ...request, search: "sampling OR -b" },
            changes: ["search"],
          },
          {
            request: { ...request, fields: ['custom["missing"]'] },
            changes: ["fields"],
          },
          { request: valid, changes: ["fields"] },
        ]),
        (query) => {
          replayed.push(query);
          return Effect.succeed(true);
        },
      );
      expect(replayed).toEqual([valid]);
    }),
);

describe("decodeQuery without arguments", () => {
  it.effect(
    "gives the CLI defaults and leaves the Libraries to the Library Scope",
    () =>
      Effect.gen(function* () {
        const query = yield* decodeQuery({});
        expect(query).toStrictEqual({
          from: "items",
          libraries: null,
          limit: 100,
          format: "json",
        });
      }),
  );

  it.effect(
    "crosses the worker seam with every argument including the output path",
    () =>
      Effect.gen(function* () {
        const decoded = yield* desktopDecodeQuery(
          cliInput({
            library: '["group:4815","personal"]',
            filter: "true",
            search: "networks",
            "search-in": "annotation, page",
            fields: '["title"]',
            sort: '[{"field":"title","direction":"asc"}]',
            limit: "3",
            output: "/exports/items.json",
            id: "export-a",
            format: "csv",
            formulas: '{"__proto__":"date.year"}',
          }),
        );
        expect(decoded.output).toBe("/exports/items.json");
        expect(decoded.searchKinds).toEqual(["annotation", "page"]);
        expect(acrossSeam(decoded)).toStrictEqual(decoded);
        expect(Object.getPrototypeOf(acrossSeam(decoded).formulas)).toBeNull();
      }),
  );
});

describe("decodeQuery limit", () => {
  it.effect("decodes a positive integer", () =>
    Effect.gen(function* () {
      const query = yield* decodeQuery({ limit: "3" });
      expect(query).toMatchObject({ limit: 3 });
    }),
  );

  it.effect("decodes limit=all to null", () =>
    Effect.gen(function* () {
      const query = yield* decodeQuery({ limit: "all" });
      expect(query).toMatchObject({
        limit: null,
      });
    }),
  );

  it.effect.each(["0", "1e3", "99999999999999999999"])(
    "rejects limit=%j",
    (limit) =>
      Effect.gen(function* () {
        const query = yield* decodeQuery({ limit });
        expect(query).toMatchObject(rejected("limit"));
      }),
  );
});

describe("decodeQuery library", () => {
  it.effect.each([
    ["personal", { type: "personal" }],
    ["group:4815", { type: "group", groupID: 4815 }],
  ] as const)("names the Library of library=%s", ([library, selector]) =>
    Effect.gen(function* () {
      const query = yield* decodeQuery({ library });
      expect(query).toMatchObject({
        libraries: {
          scope: { mode: "selected", libraries: [selector] },
          parameter: "library",
        },
      });
    }),
  );

  it.effect.each(["group:0", "My Library"])("rejects library=%j", (library) =>
    Effect.gen(function* () {
      const query = yield* decodeQuery({ library });
      expect(query).toMatchObject(rejected("library"));
    }),
  );

  it.effect("answers a malformed Library before a malformed option", () =>
    Effect.gen(function* () {
      const query = yield* decodeQuery({ library: "bad", limit: "0" });
      expect(query).toMatchObject(rejected("library"));
    }),
  );
});

describe("decodeQuery libraries", () => {
  it.effect(
    "names the Libraries in the canonical order, whatever order the caller gives",
    () =>
      Effect.gen(function* () {
        const query = yield* decodeQuery({
          library: '["group:4815","group:12","personal"]',
        });
        expect(query).toMatchObject({
          libraries: {
            scope: {
              mode: "selected",
              libraries: [
                { type: "personal" },
                { type: "group", groupID: 12 },
                { type: "group", groupID: 4815 },
              ],
            },
            parameter: "library",
          },
        });
      }),
  );

  it.effect("names every Library for libraries=all", () =>
    Effect.gen(function* () {
      const query = yield* decodeQuery({ library: "all" });
      expect(query).toMatchObject({
        libraries: { scope: { mode: "all" }, parameter: "library" },
      });
    }),
  );

  it.effect.each([
    ["no array", '"personal"'],
    ["an empty array", "[]"],
    ["a selector object", '[{"type":"personal"}]'],
    ["the word all inside the array", '["all"]'],
    ["a Library twice", '["personal","personal"]'],
  ] as const)("rejects libraries with %s", ([_name, library]) =>
    Effect.gen(function* () {
      const query = yield* decodeQuery({ library });
      expect(query).toMatchObject(rejected("library"));
    }),
  );

  it.effect("keeps the inner issue of a malformed Library selector", () =>
    Effect.gen(function* () {
      const request = yield* Effect.flip(
        desktopDecodeQuery(cliInput({ library: '["My Library"]' })),
      );
      expect(request).toMatchObject({
        parameter: "library",
        issue: {
          path: "library[0]",
          expected: anyOf(String),
          received: anyOf(String),
        },
      });
      expect(decode.rejectionDiagnostic(request)).toMatchObject({
        code: "invalid-argument",
        found: '"My Library"',
        location: { path: "library[0]" },
      });
    }),
  );
});

describe("removed libraries parameter", () => {
  it.effect.each(["all"])(
    "rejects libraries=%j even beside library",
    (libraries) =>
      Effect.gen(function* () {
        const query = yield* decodeQuery({ library: "personal", libraries });
        expect(query).toMatchObject({
          ...rejected("libraries"),
          message: stringContaining("Unknown parameter 'libraries'"),
          suggestions: [],
        });
      }),
  );
});

describe("decodeQuery fields, filter, and sort", () => {
  it.effect(
    "decodes the JSON arrays of fields and sort, and passes the filter through",
    () =>
      Effect.gen(function* () {
        const query = yield* decodeQuery({
          fields: '["title","custom[\\"a.b\\"]"]',
          filter: 'tags.contains("to-read")',
          sort: '[{"field":"title","direction":"asc"}]',
        });
        expect(query).toMatchObject({
          fields: ["title", 'custom["a.b"]'],
          filter: 'tags.contains("to-read")',
          sort: [{ field: "title", direction: "asc" }],
        });
      }),
  );

  it.effect("decodes fields=[] to identity-only rows", () =>
    Effect.gen(function* () {
      const query = yield* decodeQuery({ fields: "[]" });
      expect(query).toMatchObject({
        fields: [],
      });
    }),
  );

  it.effect.each([
    {
      name: "an unknown direction",
      value: '[{"field":"title","direction":"ascending"}]',
      issue: {
        path: "sort[0].direction",
        expected: '("asc" | "desc")',
        received: '"ascending"',
      },
    },
    {
      name: "a missing direction",
      value: '[{"field":"title"}]',
      issue: {
        path: "sort[0].direction",
        expected: '"direction"',
        received: "undefined",
      },
    },
  ])("keeps the issue for sort with $name", ({ value, issue }) =>
    Effect.gen(function* () {
      const query = yield* decodeQuery({ sort: value });
      expect(query).toMatchObject({
        location: { path: issue.path },
        found: issue.received === "Object" ? value : issue.received,
      });
      const error = yield* Effect.flip(
        desktopDecodeQuery(cliInput({ sort: value })),
      );
      expect(error).toMatchObject({
        parameter: "sort",
        issue,
      });
    }),
  );

  it.effect.each([
    {
      name: "malformed JSON array",
      value: '["title",',
      issue: {
        path: "fields",
        expected: "JSON",
        received: anyOf(String),
      },
    },
    {
      name: "a non-text array entry",
      value: '["title",5]',
      issue: { path: "fields[1]", expected: "string", received: "5" },
    },
  ])("distinguishes fields with $name", ({ value, issue }) =>
    Effect.gen(function* () {
      const query = yield* decodeQuery({ fields: value });
      expect(query).toMatchObject({
        location: { path: issue.path },
        found: issue.received === "Object" ? value : issue.received,
      });
      const error = yield* Effect.flip(
        desktopDecodeQuery(cliInput({ fields: value })),
      );
      expect(error).toMatchObject({
        parameter: "fields",
        issue,
      });
    }),
  );

  it.effect.each([["filter", "   "]] as const)(
    "rejects %s=%j",
    ([parameter, value]) =>
      Effect.gen(function* () {
        const query = yield* decodeQuery({ [parameter]: value });
        expect(query).toMatchObject(rejected(parameter));
      }),
  );
});

describe("decodeQuery formulas", () => {
  it.effect("decodes a JSON object of Formula names and expressions", () =>
    Effect.gen(function* () {
      const query = yield* decodeQuery({
        formulas: '{"year":"date.year","short":"title.slice(0, 20)"}',
        fields: "title,formula.year",
      });
      expect(query).toMatchObject({
        formulas: { year: "date.year", short: "title.slice(0, 20)" },
        fields: ["title", "formula.year"],
      });
    }),
  );

  it.effect(
    "keeps a Formula whose name is also an object member, such as __proto__",
    () =>
      Effect.gen(function* () {
        const decoded = yield* decodeQuery({
          formulas: '{"__proto__":"date.year","constructor":"title"}',
        });
        expect(decoded).toHaveProperty("formulas");
        const { formulas } = decoded as { formulas: object };
        expect(Object.entries(formulas)).toEqual([
          ["__proto__", "date.year"],
          ["constructor", "title"],
        ]);
      }),
  );

  it.effect("omits formulas when the argument is absent", () =>
    Effect.gen(function* () {
      const query = yield* decodeQuery({});
      expect(query).not.toHaveProperty("formulas");
    }),
  );

  it.effect.each([
    ["a JSON array", '["date.year"]'],
    ["an expression that is not text", '{"year":2020}'],
  ] as const)("rejects %s", ([, formulas]) =>
    Effect.gen(function* () {
      const query = yield* decodeQuery({ formulas });
      expect(query).toMatchObject(rejected("formulas"));
    }),
  );
});

describe("decodeQuery Query Context", () => {
  it("round-trips a standalone group attachment without a parent binding", () => {
    const attachment = "PDF2LIVEg4815";
    const query = acrossSeam({
      from: "annotations",
      format: "json",
      libraries: null,
      limit: null,
      context: queryContext(null, attachment),
    });
    expect(query.context).toStrictEqual({ attachment });
  });

  it.effect("binds this.item and this.attachment by Indexed Key", () =>
    Effect.gen(function* () {
      const query = yield* decodeQuery({
        "this-item": "ART2FULLg4815",
        "this-attachment": "PDF2LIVE",
      });
      expect(query).toMatchObject({
        context: { item: "ART2FULLg4815", attachment: "PDF2LIVE" },
      });
    }),
  );

  it.effect("omits the Query Context when no binding is given", () =>
    Effect.gen(function* () {
      const query = yield* decodeQuery({});
      expect(query).not.toHaveProperty("context");
    }),
  );

  it.effect.each(["this-item"])(
    "rejects a %s that is not an Indexed Key",
    (parameter) =>
      Effect.gen(function* () {
        const query = yield* decodeQuery({ [parameter]: "not a key" });
        expect(query).toMatchObject(rejected(parameter));
      }),
  );
});

describe("decodeQuery output", () => {
  it.effect("decodes an absolute path", () =>
    Effect.gen(function* () {
      const query = yield* decodeQuery({ output: "/exports/items.json" });
      expect(query).toMatchObject({
        output: "/exports/items.json",
        format: "json",
      });
    }),
  );

  it.effect.each(["relative.json", "/exports/a\0b.json"])(
    "rejects output=%j",
    (output) =>
      Effect.gen(function* () {
        const query = yield* decodeQuery({ output });
        expect(query).toMatchObject(rejected("output"));
      }),
  );
});

describe("decodeQuery parameters", () => {
  it.effect("rejects an undeclared parameter", () =>
    Effect.gen(function* () {
      const query = yield* decodeQuery({ fields: "[]", colour: "red" });
      expect(query).toMatchObject(rejected("colour"));
    }),
  );

  it.effect("keeps received parameter order for a shell-split filter", () =>
    Effect.gen(function* () {
      const params = { filter: "itemType", "==": "true", '"book"': "true" };
      const error = yield* Effect.flip(desktopDecodeQuery(cliInput(params)));
      expect(error).toMatchObject({
        parameter: "==",
        received: Object.entries(params),
        shellSplit: true,
      });
      expect(decodeCorrection(error)).toEqual({
        parameter: "filter",
        value: 'itemType == "book"',
      });
      const query = yield* decodeQuery(params);
      expect(query).toMatchObject({
        ...rejected("=="),
        suggestions: [],
      });
    }),
  );

  it.effect("rejects a vault parameter after the command name", () =>
    Effect.gen(function* () {
      const query = yield* decodeQuery({ vault: "Research" });
      expect(query).toMatchObject(rejected("vault"));
    }),
  );

  it.effect.each(["filter"])("rejects --%s", (parameter) =>
    Effect.gen(function* () {
      const query = yield* decodeQuery({ [`--${parameter}`]: "1" });
      expect(query).toMatchObject(rejected(`--${parameter}`));
    }),
  );

  it.effect("rejects a malformed switch beside a valid parameter", () =>
    Effect.gen(function* () {
      const query = yield* decodeQuery({ limit: "1", "--filter": "true" });
      expect(query).toMatchObject(rejected("--filter"));
    }),
  );

  it.effect.each(["--unknown"])("rejects unsupported switch %s", (key) =>
    Effect.gen(function* () {
      const query = yield* decodeQuery({ [key]: "true" });
      expect(query).toMatchObject({
        ...rejected(key),
      });
    }),
  );

  it.effect("decodes a query ID", () =>
    Effect.gen(function* () {
      const query = yield* decodeQuery({ id: "export-2024.v1_a" });
      expect(query).toMatchObject({
        id: "export-2024.v1_a",
      });
    }),
  );

  it.effect.each(["", "two words", "a/b", "x".repeat(129)])(
    "rejects the query ID %j",
    (id) =>
      Effect.gen(function* () {
        const query = yield* decodeQuery({ id });
        expect(query).toMatchObject(rejected("id"));
      }),
  );
});

describe("decodeSchemaArguments", () => {
  it.effect("accepts no parameter", () =>
    Effect.gen(function* () {
      const schemaArguments = yield* decodeSchemaArguments({});
      expect(schemaArguments).toStrictEqual({});
    }),
  );

  it.effect.each<[CliData, string]>([[{ library: "personal" }, "library"]])(
    "rejects %j",
    ([params, parameter]) =>
      Effect.gen(function* () {
        const schemaArguments = yield* decodeSchemaArguments(params);
        expect(schemaArguments).toMatchObject(rejected(parameter));
      }),
  );
});

describe("decodeCancelArguments", () => {
  it.effect("rejects --id", () =>
    Effect.gen(function* () {
      const cancelArguments = yield* decodeCancelArguments({
        "--id": "export-a",
      });
      expect(cancelArguments).toMatchObject(rejected("--id"));
    }),
  );

  it.effect.each<CliData>([{}])("rejects the cancel arguments %j", (params) =>
    Effect.gen(function* () {
      const cancelArguments = yield* decodeCancelArguments(params);
      expect(cancelArguments).toMatchObject(rejected("id"));
    }),
  );
});

it.effect(
  "renders decoder issue data and the recovery action in contract v3",
  () =>
    Effect.gen(function* () {
      const rejection = yield* Effect.flip(
        desktopDecodeQuery(
          cliInput({
            sort: '[{"field":"title","direction":"ascending"}]',
          }),
        ),
      );
      expect(decodeCorrection(rejection)).toEqual({
        parameter: "sort",
        value: '[{"field":"title","direction":"asc"}]',
      });
      const diagnostic = serializeReply(decode.rejectionDiagnostic(rejection));
      expect(diagnostic).toMatchObject({
        severity: "error",
        location: { path: "sort[0].direction" },
        found: '"ascending"',
        expected: ["asc", "desc"],
        suggestions: [],
      });
      expect(diagnostic.report[0]).toBe(diagnostic.message);
      expect(diagnostic.report.at(-1)).toBe(diagnostic.hint);
    }),
);

it.effect(
  "reconstructs the real empty-key shell split without inventing removed quotes",
  () =>
    Effect.gen(function* () {
      const params = { filter: "itemType", "": "=", book: "true", limit: "5" };
      const rejection = yield* Effect.flip(
        desktopDecodeQuery(cliInput(params)),
      );
      expect(rejection).toMatchObject({
        parameter: "",
        received: Object.entries(params),
        shellSplit: true,
      });
      expect(decodeCorrection(rejection)).toEqual({
        parameter: "filter",
        value: "itemType == book",
      });
    }),
);

it.effect(
  "preserves received quote characters in a reconstructed shell argument",
  () =>
    Effect.gen(function* () {
      const params = { filter: "title", "": "=", '"O\'Brien"': "true" };
      const rejection = yield* Effect.flip(
        desktopDecodeQuery(cliInput(params)),
      );
      expect(decodeCorrection(rejection)).toEqual({
        parameter: "filter",
        value: `title == "O'Brien"`,
      });
    }),
);

const decodeAnnotationQuery = (params: CliData) =>
  decodeQuery({ ...params, from: "annotations" });
it.effect.each([
  ["items", "item"],
  ["annotations", "attachment"],
] as const)(
  "rejects %s %s without a placeholder correction",
  ([from, parameter]) =>
    Effect.gen(function* () {
      const diagnostic = yield* decodeQuery({
        from,
        [parameter]: "ART2FULL",
        library: "personal",
      });
      expect(diagnostic).toMatchObject({
        code: "invalid-argument",
        message: stringContaining("Unknown parameter"),
        location: { argument: parameter },
        suggestions: [],
      });
    }),
);

it.effect.each([
  [
    { sort: '[{"field":"pageIndex","direction":"ascending"}]' },
    "sort",
    "sort[0].direction",
  ],
] as const)(
  "preserves Annotation JSON issue locations for %j",
  ([params, argument, path]) =>
    Effect.gen(function* () {
      const annotationQuery = yield* decodeAnnotationQuery(params);
      expect(annotationQuery).toMatchObject({
        code: "invalid-argument",
        location: { argument, path },
        found: anyOf(String),
        expected: anyOf(Array),
      });
    }),
);

it.effect("preserves shell-split evidence for Annotation filters", () =>
  Effect.gen(function* () {
    const request = yield* Effect.flip(
      desktopDecodeQuery(
        cliInput({
          from: "annotations",
          filter: "tags",
          "==": "true",
          '"figure"': "true",
        }),
      ),
    );
    expect(request).toMatchObject({ shellSplit: true });
    expect(decodeCorrection(request)).toEqual({
      parameter: "filter",
      value: 'tags == "figure"',
    });
    const annotationQuery = yield* decodeAnnotationQuery({
      filter: "tags",
      "==": "true",
      '"figure"': "true",
    });
    expect(annotationQuery).toMatchObject({
      code: "invalid-argument",
      suggestions: [],
    });
  }),
);

it.effect(
  "keeps Target Libraries independent of an Annotation key filter",
  () =>
    Effect.gen(function* () {
      const annotationQuery = yield* decodeAnnotationQuery({
        filter: 'item.indexedKey == "ART2FULLg4815"',
        library: "personal",
      });
      expect(annotationQuery).toMatchObject({
        filter: 'item.indexedKey == "ART2FULLg4815"',
        libraries: {
          parameter: "library",
          scope: { mode: "selected", libraries: [{ type: "personal" }] },
        },
      });
    }),
);

it.effect(
  "decodes comma lists with quoted commas and the effective Query Dataset",
  () =>
    Effect.gen(function* () {
      const query = yield* decodeQuery({
        from: "annotations",
        fields: "text,item.custom[\"a,b\"],item.custom['c,d']",
        sort: "-item.date,+item.title",
        library: "personal,group:118",
      });
      expect(query).toMatchObject({
        from: "annotations",
        fields: ["text", 'item.custom["a,b"]', "item.custom['c,d']"],
        sort: [
          { field: "item.date", direction: "desc" },
          { field: "item.title", direction: "asc" },
        ],
        libraries: {
          parameter: "library",
          scope: {
            mode: "selected",
            libraries: [{ type: "personal" }, { type: "group", groupID: 118 }],
          },
        },
      });
    }),
);

it.effect.each(["unknown"])(
  "rejects unavailable Query Dataset %s with available datasets",
  (from) =>
    Effect.gen(function* () {
      const query = yield* decodeQuery({ from });
      expect(query).toMatchObject({
        ...rejected("from"),
        expected: ["items", "attachments", "annotations"],
        report: arrayContaining([
          stringContaining("items, attachments, annotations"),
        ]),
      });
    }),
);
it.effect.each(["fields", "library"])(
  "points at an empty %s comma-list element",
  (parameter) =>
    Effect.gen(function* () {
      for (const value of ["title,,date", "title,"]) {
        const result = yield* decodeQuery({ [parameter]: value });
        expect(result).toMatchObject({
          ...rejected(parameter),
          location: {
            argument: parameter,
            path: `${parameter}[1]`,
            index: 1,
            span: { from: 6, to: 6 },
          },
        });
      }
    }),
);
it.effect("accepts equivalent field and sort forms", () =>
  Effect.gen(function* () {
    const query = yield* decodeQuery({ fields: "title,date.year" });
    const jsonFields = yield* decodeQuery({ fields: '["title","date.year"]' });
    expect(query).toEqual(jsonFields);
    const textSort = yield* decodeQuery({ sort: "-date,title" });
    const jsonSort = yield* decodeQuery({
      sort: '[{"field":"date","direction":"desc"},{"field":"title","direction":"asc"}]',
    });
    expect(textSort).toEqual(jsonSort);
    const ascendingSort = yield* decodeQuery({ sort: "+title" });
    const bareSort = yield* decodeQuery({ sort: "title" });
    expect(ascendingSort).toEqual(bareSort);
  }),
);
it.effect.each(['"a,b",title', 'custom["a\\"b,c"],title'])(
  "keeps quoted commas in %s",
  (fields) =>
    Effect.gen(function* () {
      const query = yield* decodeQuery({ fields });
      expect(query).toMatchObject({
        fields: [fields.slice(0, -6), "title"],
      });
    }),
);

it.effect(
  "decodes one group Projection Path and preserves custom-field punctuation",
  () =>
    Effect.gen(function* () {
      const query = yield* decodeQuery({ group: 'custom["review,status"]' });
      expect(query).toEqual({
        from: "items",
        libraries: null,
        limit: 100,
        format: "json",
        group: 'custom["review,status"]',
      });
      const emptyGroup = yield* decodeQuery({ group: "" });
      expect(emptyGroup).toMatchObject(rejected("group"));
    }),
);

it.effect.each(["attachments[].tags[]"])(
  "decodes the element group path %s as written",
  (group) =>
    Effect.gen(function* () {
      const query = yield* decodeQuery({ group });
      expect(query).toMatchObject({ group });
    }),
);

it.effect("accepts Attachment queries and narrowed Attachment schemas", () =>
  Effect.gen(function* () {
    const query = yield* decodeQuery({
      from: "attachments",
      fields: "title,path",
    });
    expect(query).toMatchObject({
      from: "attachments",
      fields: ["title", "path"],
    });
    const schemaArguments = yield* decodeSchemaArguments({
      from: "attachments",
    });
    expect(schemaArguments).toEqual({
      from: "attachments",
    });
  }),
);

it.effect.each(["annotations"])(
  "accepts key Projection Paths and sorting for %s",
  (from) =>
    Effect.gen(function* () {
      const query = yield* decodeQuery({
        from,
        fields: "indexedKey,key",
        sort: "indexedKey",
      });
      expect(query).toMatchObject({
        from,
        fields: ["indexedKey", "key"],
        sort: [{ field: "indexedKey", direction: "asc" }],
      });
    }),
);

it("keeps decoder prose out of every query report line", () => {
  const message = "Internal decoder detail. Call sync.";
  const reply = decode.rejectionDiagnostic({
    parameter: "library",
    message,
    hint: message,
    issue: {
      path: "library[1]",
      keys: [1],
      expected: message,
      received: "null",
      input: null,
    },
  });
  expectTypeOf<string>().not.toExtend<typeof reply.message>();
  expectTypeOf<string>().not.toExtend<(typeof reply.report)[number]>();
  const wire = serializeReply(reply);
  expect(wire.message).toContain("library[1]");
  expect(wire.report.join(" ")).not.toContain(message);
  expect(reply.expected).not.toContain(message);
});

it.effect("gives the path of an unexpected nested sort property", () =>
  Effect.gen(function* () {
    const result = yield* decodeQuery({
      sort: '[{"field":"title","direction":"asc","extra":1}]',
    });
    expect(result).toMatchObject({
      code: "invalid-argument",
      location: { argument: "sort", path: "sort[0].extra" },
    });
  }),
);

it.effect.each(["group:1"])("names the duplicate selector %s", (selector) =>
  Effect.gen(function* () {
    const rejection = yield* Effect.flip(
      desktopDecodeQuery(cliInput({ library: `personal,group:1,${selector}` })),
    );
    expect(decode.rejectionDiagnostic(rejection)).toMatchObject({
      code: "invalid-argument",
      details: { parameter: "library" },
      message: { code: "duplicate-selector", params: [{ value: selector }] },
    });
  }),
);

it.effect.each<{ name: string; args: CliData; second: object }>([
  {
    name: "a wrong sort and a wrong filter",
    args: {
      filter: "/a/ii.matches(title)",
      sort: '[{"field":"key","direction":"des"}]',
    },
    second: { code: "at", params: [{ value: "filter" }, { code: "engine" }] },
  },
  {
    name: "two wrong parts of the sort",
    args: {
      sort: '[{"field":"title","direction":"des"},{"field":"key","direction":"as"}]',
    },
    second: {
      code: "argument",
      params: [{ path: { value: "sort[1].direction" } }],
    },
  },
])("reports the place of each mistake for $name", ({ args, second }) =>
  Effect.gen(function* () {
    const rejection = yield* Effect.flip(desktopDecodeQuery(cliInput(args)));
    const reply = yield* queryRejection(rejection, "plugin", {
      decodeQuery: desktopDecodeQuery,
      replay: () => Effect.succeed(true),
    });
    expect(reply).toMatchObject({
      location: { argument: "sort", path: "sort[0].direction" },
      report: [reply.message, second, reply.hint],
    });
  }),
);
