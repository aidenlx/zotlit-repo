import type { CitationIndexHarnessOptions } from "#__fixtures__/citation-index/test-harness.ts";
import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect } from "vitest";

import { fakeCliHost } from "@zotlit/obsidian-kit/__fixtures__/cli-host.ts";
import { cliInput } from "@zotlit/obsidian-kit/worker/cli-input.ts";
import { seedWorksSql } from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import { DbUnavailable } from "@zotlit/zotero-reads/contract/rpc.ts";
import type { SourceIdentity } from "@zotlit/zotero-reads/contract/source-identity.ts";

import { registerCitationsCli } from "./register.ts";

import {
  annotationRows,
  annotationUri,
} from "#__fixtures__/citation-index/annotations.ts";
import { jsonAt } from "#__fixtures__/citation-index/json-at.ts";
import { createCitationIndexHarness } from "#__fixtures__/citation-index/test-harness.ts";

const setup = Effect.fn("CitationsCliTest.setup")(function* (
  body: string = `[@doe2024] [](${annotationUri})`,
  options: CitationIndexHarnessOptions = {
    zoteroRows: annotationRows,
    settings: { "citation.annotation-citations": true },
  },
  source: SourceIdentity | null = {
    kind: "file",
    id: "test-source",
    databasePath: "/test/zotero.sqlite",
  },
) {
  const h = yield* Effect.acquireDisposable(
    Effect.promise(() =>
      createCitationIndexHarness({ "draft.md": body }, options),
    ),
  );
  h.workspace.layoutReady();
  yield* Effect.promise(() => h.index.bridge.runPromise(h.index.whenIndexed));

  const cli = fakeCliHost();
  registerCitationsCli(cli.host, {
    vaultName: "Test Vault",
    vaultDisk: { basePath: "/test" },
    citationIndex: h.index,
    readSource: Effect.succeed(source),
  });
  return { ...h, command: cli.command };
});

it.effect.each<[string, Record<string, string>, string, string]>([
  [
    "cited-by",
    {},
    "key",
    "cited-by takes exactly one of key=<zotero-key> or citekey=<citation-key>. Neither was set.",
  ],
  [
    "cited-by",
    { key: "ABCD2345", citekey: "doe2024" },
    "citekey",
    "cited-by takes exactly one of key=<zotero-key> or citekey=<citation-key>. Both were set.",
  ],
  [
    "cited-by",
    { key: "bad" },
    "key",
    "'bad' is not a Zotero key. A Zotero key is an 8-character item key, with a 'g<group-id>' suffix for an item in a group library. To select by citation key instead, use citekey=<citation-key>.",
  ],
  ["cited-by", { citekey: "" }, "citekey", "citekey requires a value."],
  ["cited-by", { citekey: "true" }, "citekey", "citekey requires a value."],
  [
    "cited-by",
    { key: "ABCD2345", extra: "x" },
    "extra",
    "Unknown parameter 'extra' for cited-by. Accepted parameters: citekey, key, expect-source.",
  ],
  [
    "cited-by",
    { key: "ABCD2345", "expect-source": "true" },
    "expect-source",
    "expect-source requires a value.",
  ],
  [
    "references",
    {},
    "file",
    "references takes the vault-relative path of one Markdown note, as file=folder/note.md.",
  ],
  ["references", { file: "true" }, "file", "file requires a value."],
  [
    "references",
    { file: "draft.md", extra: "x" },
    "extra",
    "Unknown parameter 'extra' for references. Accepted parameters: file, expect-source.",
  ],
  ["annotation-uses", {}, "key", "key is required."],
  ["annotation-uses", { key: "" }, "key", "key requires a value."],
  ["annotation-uses", { key: "true" }, "key", "key requires a value."],
  [
    "annotation-uses",
    { key: "bad" },
    "key",
    "Use key=<annotation-key>: an 8-character Annotation key, with a 'g<group-id>' suffix for a group library.",
  ],
  [
    "annotation-uses",
    { key: "ANN23456gwrong" },
    "key",
    "Use key=<annotation-key>: an 8-character Annotation key, with a 'g<group-id>' suffix for a group library.",
  ],
  [
    "annotation-uses",
    { key: "ANN23456", citekey: "doe2024" },
    "citekey",
    "Unknown parameter 'citekey' for annotation-uses. Accepted parameters: key, expect-source.",
  ],
  [
    "annotation-uses",
    { key: "ANN23456", "expect-source": "true" },
    "expect-source",
    "expect-source requires a value.",
  ],
  [
    "citations-guide",
    { topic: "positions" },
    "topic",
    "Unknown parameter 'topic': citations-guide takes no parameters.",
  ],
])(
  "rejects invalid %s parameters with the exact parameter and an actionable message",
  ([name, params, parameter, message]) =>
    Effect.gen(function* () {
      const h = yield* setup();
      const handler = yield* h
        .command(`zotlit:${name}`)
        .handler(cliInput(params));
      const result: unknown = JSON.parse(handler);
      expect(result).toMatchObject({
        contractVersion: 5,
        ok: false,
        diagnostic: {
          code: "INVALID_SELECTOR",
          message,
          details: { parameter },
        },
      });
      expect(jsonAt(result, "identity")).toBeUndefined();
    }),
);

it.effect.each(["cited-by", "references", "annotation-uses"])(
  "rejects a wrong source for %s",
  (name) =>
    Effect.gen(function* () {
      const h = yield* setup();
      const params: Record<string, string> =
        name === "references" ? { file: "draft.md" } : { key: "ABCD2345" };
      const handler = yield* h
        .command(`zotlit:${name}`)
        .handler(cliInput({ ...params, "expect-source": "other" }));
      const result: unknown = JSON.parse(handler);
      expect(result).toMatchObject({
        ok: false,
        diagnostic: {
          code: "TARGET_MISMATCH",
          message:
            "Expected Zotero source 'other', connected to 'test-source'.",
        },
      });
    }),
);

it.effect(
  "names the Zotero online library as the source and accepts its source ID",
  () =>
    Effect.gen(function* () {
      const online: SourceIdentity = {
        kind: "web-api",
        id: "web-api:42",
        userID: 42,
        username: "reader",
      };
      const h = yield* setup(undefined, undefined, online);
      const handler = yield* h
        .command("zotlit:references")
        .handler(cliInput({ file: "draft.md", "expect-source": "web-api:42" }));
      const result: unknown = JSON.parse(handler);
      expect(result).toMatchObject({ ok: true, identity: { source: online } });
    }),
);

it.effect("rejects an expected source while no source is known", () =>
  Effect.gen(function* () {
    const h = yield* setup(undefined, undefined, null);
    const handler = yield* h
      .command("zotlit:references")
      .handler(cliInput({ file: "draft.md", "expect-source": "web-api:42" }));
    const result: unknown = JSON.parse(handler);
    expect(result).toMatchObject({
      ok: false,
      identity: { source: null },
      diagnostic: {
        code: "TARGET_MISMATCH",
        message:
          "Expected Zotero source 'web-api:42', connected to 'unresolved'.",
        details: { actual: null },
      },
    });
  }),
);

it.effect(
  "reports References, Cited By and Annotation uses in source order with one-based positions",
  () =>
    Effect.gen(function* () {
      const h = yield* setup(`[@doe2024]\n[](${annotationUri})`);
      const handler = yield* h
        .command("zotlit:references")
        .handler(cliInput({ file: "draft.md" }));
      const references: unknown = JSON.parse(handler);
      expect(references).toMatchObject({
        contractVersion: 5,
        ok: true,
        entries: [
          {
            kind: "resolved",
            key: "ABCD2345",
            refNumber: 1,
            occurrences: [
              {
                kind: "citekey",
                raw: "doe2024",
                position: { start: { line: 1, col: 2, offset: 1 } },
              },
              {
                kind: "annotation",
                raw: "ANN23456",
                position: { start: { line: 2, col: 1, offset: 11 } },
              },
            ],
          },
        ],
        omittedSyntaxes: [],
        database: "ready",
      });
      const citedOutput = yield* h
        .command("zotlit:cited-by")
        .handler(cliInput({ citekey: "doe2024" }));
      const cited: unknown = JSON.parse(citedOutput);
      expect(cited).toMatchObject({
        ok: true,
        item: { key: "ABCD2345", citekey: "doe2024" },
        groups: [
          {
            path: "draft.md",
            occurrences: jsonAt(references, "entries", 0, "occurrences"),
          },
        ],
        coverage: "complete",
      });
      const usesOutput = yield* h
        .command("zotlit:annotation-uses")
        .handler(cliInput({ key: "ANN23456" }));
      const used: unknown = JSON.parse(usesOutput);
      expect(used).toMatchObject({
        ok: true,
        groups: [
          {
            path: "draft.md",
            occurrences: [
              {
                form: "citation",
                text: "",
                position: { start: { line: 2, col: 1, offset: 11 } },
              },
            ],
          },
        ],
      });
    }),
);

it.effect(
  "presents grouped unresolved, missing Annotation and malformed outcomes",
  () =>
    Effect.gen(function* () {
      const h = yield* setup(
        "[@unknown] [](zotero://open/library/items/PDF23456?annotation=ZZZZZZZZ) [](zotero://open/library/items/PDF23456)",
      );
      const handler = yield* h
        .command("zotlit:references")
        .handler(cliInput({ file: "draft.md" }));
      const result: unknown = JSON.parse(handler);
      expect(jsonAt(result, "entries")).toMatchObject([
        { kind: "unresolved", citekey: "unknown" },
        { kind: "unresolved", annotationKey: "ZZZZZZZZ" },
        { kind: "malformed" },
      ]);
      const set = yield* Effect.promise(() =>
        h.index.bridge.runPromise(h.index.getDocumentCitationSet(h.draft)),
      );
      expect(set.citations.map((c) => c.outcome)).toMatchObject([
        { kind: "unresolved-key" },
        { kind: "missing-annotation" },
      ]);
      expect(set.errors[0]?.outcome).toEqual({ kind: "malformed" });
    }),
);

it.effect("keeps a failed source read distinct from a missing Item", () =>
  Effect.gen(function* () {
    const h = yield* setup();
    h.db.snapshotError = DbUnavailable.make({
      message: "test database unreadable",
    });
    const handler = yield* h
      .command("zotlit:references")
      .handler(cliInput({ file: "draft.md" }));
    const result: unknown = JSON.parse(handler);
    expect(result).toMatchObject({
      ok: true,
      database: "unreadable",
      entries: [{ kind: "unreadable" }],
    });
  }),
);

it.effect("reports selector misses and empty Annotation uses", () =>
  Effect.gen(function* () {
    const h = yield* setup();
    const handler = yield* h
      .command("zotlit:cited-by")
      .handler(cliInput({ key: "ZZZZZZZZ" }));
    expect(JSON.parse(handler)).toMatchObject({
      ok: false,
      diagnostic: { code: "KEY_NOT_FOUND" },
    });
    const unknownCitekeyOutput = yield* h
      .command("zotlit:cited-by")
      .handler(cliInput({ citekey: "unknown" }));
    expect(JSON.parse(unknownCitekeyOutput)).toMatchObject({
      ok: false,
      diagnostic: { code: "KEY_NOT_FOUND" },
    });
    const absentFileOutput = yield* h
      .command("zotlit:references")
      .handler(cliInput({ file: "absent.md" }));
    expect(JSON.parse(absentFileOutput)).toMatchObject({
      ok: false,
      diagnostic: { code: "FILE_NOT_FOUND" },
    });
    const unknownAnnotationOutput = yield* h
      .command("zotlit:annotation-uses")
      .handler(cliInput({ key: "ZZZZZZZZ" }));
    expect(JSON.parse(unknownAnnotationOutput)).toMatchObject({
      ok: true,
      groups: [],
    });
  }),
);

it.effect("prints the guide as prose with all four commands", () =>
  Effect.gen(function* () {
    const h = yield* setup();
    const guide = yield* h
      .command("zotlit:citations-guide")
      .handler(cliInput({}));
    expect(guide).toContain("ZOTLIT-CITATIONS(1)");
    for (const command of [
      "cited-by",
      "references",
      "annotation-uses",
      "citations-guide",
    ])
      expect(guide).toContain(`zotlit:${command}`);
  }),
);

it.effect(
  "presents one Ambiguous Citation Key outcome in References and selector diagnostics",
  () =>
    Effect.gen(function* () {
      const h = yield* setup("[@same] [[Doe 2024]]", {
        settings: { "citation.wikilink-citations": true },
        zoteroRows: seedWorksSql([
          { itemID: 1, key: "ABCD2345", citationKey: "same" },
          { itemID: 2, key: "EFGH6789", citationKey: "same" },
        ]),
      });
      const set = yield* Effect.promise(() =>
        h.index.bridge.runPromise(h.index.getDocumentCitationSet(h.draft)),
      );
      expect(set.citations[0]?.outcome).toMatchObject({
        kind: "ambiguous-key",
        citekey: "same",
        candidates: [{ indexedKey: "ABCD2345" }, { indexedKey: "EFGH6789" }],
      });
      const handler = yield* h
        .command("zotlit:references")
        .handler(cliInput({ file: "draft.md" }));
      const reference: unknown = JSON.parse(handler);
      expect(jsonAt(reference, "entries", 0)).toMatchObject({
        kind: "ambiguous",
        citekey: "same",
        candidates: [
          { key: "ABCD2345", libraryID: 1 },
          { key: "EFGH6789", libraryID: 1 },
        ],
      });
      expect(jsonAt(reference, "entries", 1)).toMatchObject({
        kind: "resolved",
        key: "ABCD2345",
        linkpath: "Doe 2024",
      });
      const citedOutput = yield* h
        .command("zotlit:cited-by")
        .handler(cliInput({ citekey: "same" }));
      const cited: unknown = JSON.parse(citedOutput);
      expect(jsonAt(cited, "diagnostic")).toMatchObject({
        code: "AMBIGUOUS_CITEKEY",
        details: { candidates: jsonAt(reference, "entries", 0, "candidates") },
      });
    }),
);

it.effect("reports a missing Item separately from an unresolved key", () =>
  Effect.gen(function* () {
    const h = yield* setup("[[Doe 2024]]", {
      citekeys: [],
      settings: { "citation.wikilink-citations": true },
    });
    const set = yield* Effect.promise(() =>
      h.index.bridge.runPromise(h.index.getDocumentCitationSet(h.draft)),
    );
    expect(set.citations[0]?.outcome).toEqual({
      kind: "missing-item",
      key: "ABCD2345",
    });
    const handler = yield* h
      .command("zotlit:references")
      .handler(cliInput({ file: "draft.md" }));
    const result: unknown = JSON.parse(handler);
    expect(jsonAt(result, "entries", 0)).toMatchObject({
      kind: "missing",
      key: "ABCD2345",
    });
  }),
);

it.effect.each(["PDF23456", "NTEE2345"])(
  "keeps existing child Item %s present with a null summary",
  (key) =>
    Effect.gen(function* () {
      const h = yield* setup("[[Doe 2024]]", {
        zoteroRows: `${annotationRows}
        insert into itemTypes (itemTypeID, typeName) values (101, 'note');
        insert into items (itemID, itemTypeID, libraryID, key) values (40, 101, 1, 'NTEE2345');
        insert into itemNotes (itemID, parentItemID, note, title) values (40, 1, 'Note body', 'Note');
      `,
        settings: { "citation.wikilink-citations": true },
      });
      h.metadataCache.setFrontmatter(
        h.noteIndex.bridge.runSync(
          h.noteIndex.getNotesByItemKey("ABCD2345"),
        )[0]!,
        {
          "zotero-key": key,
        },
      );
      const handler = yield* h
        .command("zotlit:cited-by")
        .handler(cliInput({ key }));
      const answer: unknown = JSON.parse(handler);
      expect(answer).toMatchObject({
        ok: true,
        item: { key, citekey: null, summary: null },
      });
      const set = yield* Effect.promise(() =>
        h.index.bridge.runPromise(h.index.getDocumentCitationSet(h.draft)),
      );
      expect(set.citations[0]?.outcome).toEqual({
        kind: "ineligible-item",
        key,
      });
      const referencesOutput = yield* h
        .command("zotlit:references")
        .handler(cliInput({ file: "draft.md" }));
      const references: unknown = JSON.parse(referencesOutput);
      expect(jsonAt(references, "entries")).toMatchObject([
        { kind: "resolved", key, summary: null },
      ]);
    }),
);
