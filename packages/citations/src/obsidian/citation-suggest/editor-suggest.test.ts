import type {
  CitationKeyResolution,
  DocumentCitationSet,
} from "#obsidian/citation-index/service.ts";
import { Text } from "@codemirror/state";
import { it as effectIt } from "@effect/vitest";
import { DateTime, Effect } from "effect";
import { TestClock } from "effect/testing";
import type {
  App,
  Editor,
  EditorPosition,
  EditorSuggestContext,
} from "obsidian";
import { TFile } from "obsidian";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { placeInsertion } from "@zotlit/annotations/obsidian/annot-view/async-insert.ts";
import { openTestBridge } from "@zotlit/plugin-kernel/__fixtures__/effect-bridge.ts";
import { captureLogRecords } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { scopedBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import type { EffectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import type { LogRecord } from "@zotlit/plugin-kernel/effect-log.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { buildItemLookup } from "@zotlit/plugin-services/obsidian/item-lookup/__fixtures__.ts";
import type { SearchRow } from "@zotlit/plugin-services/obsidian/item-lookup/guidance.ts";
import type { SearchSessionOptions } from "@zotlit/plugin-services/obsidian/item-lookup/handle.ts";
import type {
  SearchHit,
  SearchNotice,
} from "@zotlit/plugin-services/obsidian/item-lookup/service.ts";
import type { UseKind } from "@zotlit/plugin-services/obsidian/use-ledger/service.ts";
import { lookupAnswer } from "@zotlit/zotero-reads/__fixtures__/citation-lookup.ts";
import {
  inProcessClient,
  memoryOpener,
} from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import type { CitekeyResolution } from "@zotlit/zotero-reads/contract/citation-lookup.ts";
import { DbUnavailable } from "@zotlit/zotero-reads/contract/rpc.ts";
import { layerRcRef } from "@zotlit/zotero-reads/worker/connection.ts";

import { readDocumentCitedKeys } from "./document-citations.ts";
import {
  CitationEditorSuggest,
  resolveCitationInsert,
  resolveCitationTrigger,
} from "./editor-suggest.ts";
import type { CitationSuggestDeps } from "./register.ts";

import { changeSignal } from "#__fixtures__/change-signal.ts";
import {
  createCitationIndexHarness,
  KEY_A,
} from "#__fixtures__/citation-index/test-harness.ts";
import { defaults } from "#__fixtures__/settings.ts";
import { CitationIndex } from "#obsidian/citation-index/service.ts";

let bridge: ReturnType<typeof openTestBridge>;
beforeEach(() => {
  bridge = openTestBridge();
  return () => bridge[Symbol.asyncDispose]();
});

const suggestDebug = (records: readonly LogRecord[]) =>
  records
    .filter(
      (record) =>
        record.level === "debug" &&
        record.category.join(".") === "zotlit.obsidian.views.citation-suggest",
    )
    .map((record) => record.properties);

function makeHit(citationKey: string | null): SearchHit {
  return searchHit("ABC123", "ABC123", citationKey);
}

function searchHit(
  key: string,
  indexedKey: string,
  citationKey: string | null,
): SearchHit {
  return stubService<SearchHit>("SearchHit", {
    item: stubService<SearchHit["item"]>("Item", {
      key,
      indexedKey,
      fields: stubService<SearchHit["item"]["fields"]>("ItemFields", {
        citationKey,
      }),
    }),
  });
}

function insertDeps(
  renderCitation: CitationSuggestDeps["citationTemplate"]["renderCitation"],
  resolved: CitekeyResolution = { kind: "unique", item: UNIQUE_ITEM },
  resolution: CitationKeyResolution = "fresh",
): Pick<CitationSuggestDeps, "citationTemplate" | "citationLookup" | "bridge"> {
  return {
    bridge,
    citationTemplate: stubService<CitationSuggestDeps["citationTemplate"]>(
      "CitationTemplate",
      { renderCitation },
    ),
    citationLookup: stubService<CitationSuggestDeps["citationLookup"]>(
      "CitationLookup",
      {
        read: ({ citekeys }) =>
          Effect.suspend(() => {
            if (resolution === "failed")
              return Effect.fail(
                new DbUnavailable({ message: "Citation lookup failed" }),
              );
            return Effect.succeed(
              lookupAnswer(
                Object.fromEntries(
                  (citekeys ?? []).map((key) => [key, resolved]),
                ),
              ),
            );
          }),
        current: Effect.succeed({
          status: resolution ?? "pending",
          revision: null,
          stopped: false,
        }),
      },
    ),
  };
}

const UNIQUE_ITEM = {
  itemID: 1,
  libraryID: 1,
  key: "ABC123",
  indexedKey: "ABC123",
};

describe("resolveCitationInsert", async () => {
  effectIt.effect("interruption reports no insertion outcome", () =>
    Effect.promise(async () => {
      await using bridge = openTestBridge();
      const deps = insertDeps(() => "[@abc2024]");
      const started = Promise.withResolvers<void>();
      const pending = resolveCitationInsert(
        {
          ...deps,
          bridge,
          citationLookup: {
            ...deps.citationLookup,
            read: () =>
              Effect.sync(() => started.resolve()).pipe(
                Effect.andThen(Effect.never),
              ),
          },
        },
        makeHit("abc2024"),
        "main",
      );
      await started.promise;
      await bridge[Symbol.asyncDispose]();
      expect(await pending).toBeNull();
    }),
  );

  effectIt.effect(
    "resolves to a not-ready notice when the template isn't loaded yet",
    () =>
      Effect.promise(async () => {
        const renderCitation = vi.fn().mockReturnValue(null);
        const hit = makeHit("abc2024");

        const outcome = await resolveCitationInsert(
          insertDeps(renderCitation),
          hit,
          "main",
        );

        expect(renderCitation).toHaveBeenCalledWith(
          [{ citationKey: "abc2024", item: hit.item }],
          "main",
        );
        expect(outcome).toEqual({
          kind: "notice",
          message: m.notice_template_not_ready(),
        });
      }),
  );

  effectIt.effect(
    "resolves an inert-template error to a notice carrying its own message",
    () =>
      Effect.promise(async () => {
        const renderCitation = vi.fn(() => ({
          inert: "The citation text is inert",
        }));

        const outcome = await resolveCitationInsert(
          insertDeps(renderCitation),
          makeHit("abc2024"),
          "main",
        );

        expect(outcome).toEqual({
          kind: "notice",
          message: "The citation text is inert",
        });
      }),
  );

  effectIt.effect(
    "rethrows render errors that are not inert-template errors",
    () =>
      Effect.promise(async () => {
        const renderCitation = vi.fn(() => {
          throw new Error("boom");
        });

        await expect(
          resolveCitationInsert(
            insertDeps(renderCitation),
            makeHit("abc2024"),
            "main",
          ),
        ).rejects.toThrow("boom");
      }),
  );

  effectIt.effect(
    "resolves to a no-citekey notice without rendering when the item has none",
    () =>
      Effect.promise(async () => {
        const renderCitation = vi.fn();

        const outcome = await resolveCitationInsert(
          insertDeps(renderCitation),
          makeHit(null),
          "main",
        );

        expect(renderCitation).not.toHaveBeenCalled();
        expect(outcome).toEqual({
          kind: "notice",
          message: m.notice_no_citekey({ key: "ABC123" }),
        });
      }),
  );

  effectIt.effect(
    "refuses a Citation Key that names several Zotero Items",
    () =>
      Effect.promise(async () => {
        const renderCitation = vi.fn();

        const outcome = await resolveCitationInsert(
          insertDeps(renderCitation, {
            kind: "ambiguous",
            candidates: [
              UNIQUE_ITEM,
              {
                itemID: 2,
                libraryID: 4,
                key: "ROE2025",
                indexedKey: "ROE2025g7",
              },
            ],
          }),
          makeHit("abc2024"),
          "main",
        );

        expect(renderCitation).not.toHaveBeenCalled();
        expect(outcome).toEqual({
          kind: "notice",
          message: m.notice_citekey_ambiguous_insert({ citekey: "abc2024" }),
        });
      }),
  );

  effectIt.effect(
    "refuses an insert while the resolution snapshot has no answer yet",
    () =>
      Effect.promise(async () => {
        const renderCitation = vi.fn();

        const outcome = await resolveCitationInsert(
          insertDeps(renderCitation, { kind: "missing" }, null),
          makeHit("abc2024"),
          "main",
        );

        expect(renderCitation).not.toHaveBeenCalled();
        expect(outcome).toEqual({
          kind: "notice",
          message: m.notice_citekey_not_ready(),
        });
      }),
  );

  effectIt.effect(
    "refuses insertion when a fresh lookup fails despite a held answer",
    () =>
      Effect.promise(async () => {
        const renderCitation = vi.fn().mockReturnValue("[@abc2024]");

        const outcome = await resolveCitationInsert(
          insertDeps(
            renderCitation,
            { kind: "unique", item: UNIQUE_ITEM },
            "failed",
          ),
          makeHit("abc2024"),
          "main",
        );

        expect(renderCitation).not.toHaveBeenCalled();
        expect(outcome).toEqual({
          kind: "notice",
          message: m.notice_citekey_not_ready(),
        });
      }),
  );
});

describe("resolveCitationTrigger", () => {
  const knownKeys = new Set([
    "rougier2014",
    "smith:2024/a.b-c",
    "key,with,commas",
  ]);
  const isKnownCitekey = (key: string): boolean => knownKeys.has(key);

  it.each([
    "[@rougier2014,]",
    "[@rougier2014, p]",
    "[@rougier2014, p. 1]",
    "【@rougier2014, p】",
    "[@smith:2024/a.b-c, p]",
    "[@{key,with,commas}, p]",
  ])("keeps locator edits out of the suggester: %s", (line) => {
    for (const atTrigger of [false, true]) {
      expect(
        resolveCitationTrigger(line, line.length - 1, {
          atTrigger,
          isKnownCitekey,
        }),
      ).toBeNull();
    }
  });

  it.each([
    "Ten Simple Rules",
    "Methods, results",
    "rougier2014 figures",
    "smith:2024/a.b-c",
    "{key,with,commas}",
  ])("keeps title and citation-key queries searchable: %s", (query) => {
    const line = `[@${query}]`;
    expect(
      resolveCitationTrigger(line, line.length - 1, {
        atTrigger: false,
        isKnownCitekey,
      }),
    ).toEqual({ start: 0, end: line.length, query, variant: "main" });
  });

  it("prefers the Bracket Trigger over the At Trigger even when at-trigger is enabled", () => {
    const bracketLine = "see [@foo";
    const wideBracketLine = "见【@foo";
    expect(
      resolveCitationTrigger(bracketLine, bracketLine.length, {
        atTrigger: true,
      }),
    ).toEqual({ start: 4, end: 9, query: "foo", variant: "main" });
    expect(
      resolveCitationTrigger(wideBracketLine, wideBracketLine.length, {
        atTrigger: true,
      }),
    ).toEqual({ start: 1, end: 6, query: "foo", variant: "main" });
  });

  it("does not extend `end` when the adjacent char is a bracket but the trigger isn't", () => {
    const line = "(@foo]";
    expect(resolveCitationTrigger(line, 5, { atTrigger: true })).toEqual({
      start: 1,
      end: 5,
      query: "foo",
      variant: "main",
    });
  });

  it.each([
    ["line start", "@foo", 0],
    ["a preceding space", " @foo", 1],
    ["a preceding `(`", "(@foo", 1],
    ["a preceding `{`", "{@foo", 1],
    ["a preceding `（`", "（@foo", 1],
    ["a preceding `「`", "「@foo", 1],
    ['a preceding `"`', '"@foo', 1],
    ["a preceding `'`", "'@foo", 1],
  ])("fires the At Trigger at %s", (_label, line, start) => {
    expect(
      resolveCitationTrigger(line, line.length, { atTrigger: true }),
    ).toEqual({
      start,
      end: line.length,
      query: "foo",
      variant: "main",
    });
  });

  it("never fires mid-word", () => {
    const line = "user@example.com";
    expect(
      resolveCitationTrigger(line, line.length, { atTrigger: true }),
    ).toBeNull();
  });

  it("converts underscores to spaces in At Trigger queries only", () => {
    const atLine = "@machine_learning";
    expect(
      resolveCitationTrigger(atLine, atLine.length, { atTrigger: true }),
    ).toEqual({
      start: 0,
      end: atLine.length,
      query: "machine learning",
      variant: "main",
    });

    const bracketLine = "[@machine_learning";
    expect(
      resolveCitationTrigger(bracketLine, bracketLine.length, {
        atTrigger: true,
      }),
    ).toEqual({
      start: 0,
      end: bracketLine.length,
      query: "machine_learning",
      variant: "main",
    });
  });

  it("strips a trailing `/` and asks for the alt variant in the Bracket Trigger", () => {
    const line = "[@foo/";
    expect(
      resolveCitationTrigger(line, line.length, { atTrigger: false }),
    ).toEqual({
      start: 0,
      end: line.length,
      query: "foo",
      variant: "alt",
    });
  });

  it("strips a trailing `/` (before underscore conversion) and asks for the alt variant in the At Trigger", () => {
    const line = "@foo_bar/";
    expect(
      resolveCitationTrigger(line, line.length, { atTrigger: true }),
    ).toEqual({
      start: 0,
      end: line.length,
      query: "foo bar",
      variant: "alt",
    });
  });

  it("fires on a bare `@` with an empty query", () => {
    const line = "@";
    expect(resolveCitationTrigger(line, 1, { atTrigger: true })).toEqual({
      start: 0,
      end: 1,
      query: "",
      variant: "main",
    });
  });

  it("never fires on the full-width `＠`", () => {
    const line = "＠foo";
    expect(
      resolveCitationTrigger(line, line.length, { atTrigger: true }),
    ).toBeNull();
  });

  it("does not fire the At Trigger when at-trigger is disabled, but the Bracket Trigger is unaffected", () => {
    expect(resolveCitationTrigger("@foo", 4, { atTrigger: false })).toBeNull();
    expect(resolveCitationTrigger(" @foo", 5, { atTrigger: false })).toBeNull();

    const bracketLine = "[@foo]";
    expect(
      resolveCitationTrigger(bracketLine, 5, { atTrigger: false }),
    ).toEqual({
      start: 0,
      end: 6,
      query: "foo",
      variant: "main",
    });
  });

  it("ends the At Trigger query at the first space, so trailing content after it never fires", () => {
    const line = "@foo bar";
    expect(
      resolveCitationTrigger(line, line.length, { atTrigger: true }),
    ).toBeNull();
  });
});

describe("a placed citation and the triggers", () => {
  const placeAtEnd = (line: string, citation: string) => {
    const { insert, cursor } = placeInsertion(citation, {
      kind: "citation",
      doc: Text.of([line]),
      range: { from: line.length, to: line.length },
    });
    return { line: `${line}${insert}`, cursor: line.length + cursor };
  };

  it("keeps an unpadded bracketed citation from re-matching either trigger", () => {
    const placed = placeAtEnd("see ", "[@smith2024]");
    expect(placed.line).toBe("see [@smith2024]");
    expect(
      resolveCitationTrigger(placed.line, placed.cursor, { atTrigger: true }),
    ).toBeNull();
  });

  it("keeps the padded alternate format from re-matching the At Trigger", () => {
    const placed = placeAtEnd("see ", "@smith2024");
    expect(
      resolveCitationTrigger(placed.line, placed.cursor, { atTrigger: true }),
    ).toBeNull();
  });
});

describe("Citation Suggester document citations", () => {
  const file = new TFile();
  file.path = "Draft.md";
  const context = {
    file,
    editor: stubService<Editor>("Editor", {}),
    start: { line: 0, ch: 0 },
    end: { line: 0, ch: 2 },
    query: "",
  } satisfies EditorSuggestContext;

  function setup(
    read: CitationSuggestDeps["citationIndex"]["getDocumentCitationSet"],
    run: EffectBridge = bridge,
  ) {
    const search = vi.fn().mockResolvedValue([]);
    const close = vi.fn();
    const suggest = new CitationEditorSuggest(
      stubService<CitationSuggestDeps>("CitationSuggestDeps", {
        app: stubService<App>("App", {}),
        lookup: stubService<CitationSuggestDeps["lookup"]>("ItemLookup", {
          openSession: () => ({
            search,
            missingComponent: () => null,
            close,
            [Symbol.dispose]: close,
          }),
        }),
        citationIndex: stubService<CitationSuggestDeps["citationIndex"]>(
          "CitationIndex",
          { getDocumentCitationSet: read },
        ),
        settings: { current: Effect.succeed(defaults) },
        bridge: run,
      }),
    );
    return { suggest, search, [Symbol.dispose]: () => suggest.close() };
  }

  effectIt.effect(
    "uses the Document Citation Set through comments, math and nested code",
    () =>
      Effect.promise(async () => {
        await using index = await createCitationIndexHarness({
          "draft.md": [
            "%% [@roe2025] %%",
            "$x [@roe2025]$",
            "> [!note] Example",
            "> ~~~",
            "> [@roe2025]",
            "> ~~~",
            "",
            "$5 [@doe2024] x$",
          ].join("\n"),
        });
        const set = await index.index.bridge.runPromise(
          index.index.getDocumentCitationSet(index.draft),
        );
        expect(set.citations.map(({ indexedKey }) => indexedKey)).toEqual([
          KEY_A,
        ]);
        using h = setup(
          index.runtime.runSync(CitationIndex).getDocumentCitationSet,
        );
        await h.suggest.getSuggestions({ ...context, file: index.draft });
        expect(h.search).toHaveBeenCalledWith("", {
          limit: 50,
          cited: [KEY_A],
        });
      }),
  );

  effectIt.effect("reads once per dropdown and skips unresolved keys", () =>
    Effect.promise(async () => {
      const read = vi.fn(() =>
        Effect.succeed(
          stubService<DocumentCitationSet>("DocumentCitationSet", {
            citations: [
              { indexedKey: "AAAA2222" },
              { indexedKey: null },
              { indexedKey: "BBBB3333g2" },
            ].map((citation) =>
              stubService<DocumentCitationSet["citations"][number]>(
                "Citation",
                citation,
              ),
            ),
          }),
        ),
      );
      using h = setup(read);
      await h.suggest.getSuggestions(context);
      await h.suggest.getSuggestions({ ...context, query: "Paper" });
      expect(read).toHaveBeenCalledTimes(1);
      expect(read).toHaveBeenCalledWith(file);
      expect(h.search).toHaveBeenLastCalledWith("Paper", {
        limit: 50,
        cited: ["AAAA2222", "BBBB3333g2"],
      });
      h.suggest.close();
      await h.suggest.getSuggestions(context);
      expect(read).toHaveBeenCalledTimes(2);
    }),
  );

  effectIt.effect(
    "keeps the newest hits visible when keystrokes overlap a document read",
    () =>
      Effect.promise(async () => {
        const document = Promise.withResolvers<DocumentCitationSet>();
        await using stack = new AsyncDisposableStack();
        const lookup = await buildItemLookup(
          inProcessClient(
            layerRcRef(
              memoryOpener(
                () => `
        insert into libraries (libraryID, type, version, clientVersion)
          values (1, 'user', 1, 0);
        insert into itemTypes (itemTypeID, typeName) values (1, 'journalArticle');
        insert into fieldsCombined (fieldID, fieldName, custom) values (10, 'title', 0);
        insert into itemDataValues (valueID, value) values (1, 'Alpha');
        insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key)
          values (1, 1, '2024-01-01 00:00:00', '2024-01-01 00:00:00', 1, 'ALPHA222');
        insert into itemData (itemID, fieldID, valueID) values (1, 10, 1);
      `,
              ).open,
            ),
          ),
          [{ selector: { type: "personal" }, libraryID: 1, name: null }],
          stack,
        );
        const suggest = new CitationEditorSuggest(
          stubService<CitationSuggestDeps>("CitationSuggestDeps", {
            app: stubService<App>("App", {}),
            lookup,
            citationIndex: stubService<CitationSuggestDeps["citationIndex"]>(
              "CitationIndex",
              {
                getDocumentCitationSet: () =>
                  Effect.promise((_signal) => document.promise),
              },
            ),
            settings: { current: Effect.succeed(defaults) },
            bridge,
          }),
        );
        using _close = { [Symbol.dispose]: () => suggest.close() };
        const close = vi.spyOn(suggest, "close");
        const showSuggestions = (hits: SearchRow[]) => {
          if (hits.length === 0) suggest.close();
          return hits.map((hit) => ("item" in hit ? hit.item.indexedKey : ""));
        };
        const first = suggest
          .getSuggestions({ ...context, query: "missing" })
          .then(showSuggestions);
        const second = suggest
          .getSuggestions({ ...context, query: "Alpha" })
          .then(showSuggestions);
        document.resolve(
          stubService<DocumentCitationSet>("DocumentCitationSet", {
            citations: [],
          }),
        );

        expect(await Promise.all([first, second])).toEqual([
          ["ALPHA222"],
          ["ALPHA222"],
        ]);
        expect(close).not.toHaveBeenCalled();
      }),
  );

  effectIt.effect("unload leaves the document citation fallback silent", () =>
    Effect.promise(async () => {
      await using bridge = openTestBridge();
      using logs = captureLogRecords();
      const started = Promise.withResolvers<void>();
      const pending = readDocumentCitedKeys(
        {
          bridge,
          citationIndex: {
            getDocumentCitationSet: () => {
              started.resolve();
              return Effect.never;
            },
          },
        },
        file,
        new AbortController().signal,
      ).then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      );
      await started.promise;
      await bridge[Symbol.asyncDispose]();
      expect(await pending).toEqual({ value: [] });
      expect(suggestDebug(logs.records)).toEqual([]);
    }),
  );

  effectIt.effect("keeps searching when document citations fail", () =>
    Effect.promise(async () => {
      using logs = captureLogRecords();
      const error = new DbUnavailable({ message: "Index unavailable" });
      using h = setup(vi.fn(() => Effect.fail(error)));
      await h.suggest.getSuggestions(context);
      expect(h.search).toHaveBeenCalledWith("", { limit: 50, cited: [] });
      expect(suggestDebug(logs.records)).toEqual([{ reason: "failed", error }]);
    }),
  );

  effectIt.effect(
    "bounds a slow document read at 150 ms and retains the fallback for the session",
    () =>
      Effect.gen(function* () {
        const run = yield* scopedBridge;
        const cancelled = vi.fn();
        const read = vi.fn(() =>
          Effect.never.pipe(Effect.onInterrupt(() => Effect.sync(cancelled))),
        );
        using h = setup(read, run);
        const pending = h.suggest.getSuggestions(context);
        yield* TestClock.adjust(149);
        expect(h.search).not.toHaveBeenCalled();
        yield* TestClock.adjust(1);
        yield* Effect.promise(() => pending);
        expect(h.search).toHaveBeenCalledWith("", { limit: 50, cited: [] });
        expect(cancelled).toHaveBeenCalledOnce();
        yield* Effect.promise(() => h.suggest.getSuggestions(context));
        expect(read).toHaveBeenCalledTimes(1);
      }),
  );

  effectIt.effect("drops a pending answer when the dropdown closes", () =>
    Effect.promise(async () => {
      using logs = captureLogRecords();
      const read = vi.fn(() => Effect.never);
      using h = setup(read);
      const pending = h.suggest.getSuggestions(context);
      h.suggest.close();
      await expect(pending).resolves.toEqual([]);
      expect(suggestDebug(logs.records)).toEqual([{ reason: "aborted" }]);
      expect(h.search).not.toHaveBeenCalled();
    }),
  );
});

describe("Citation Suggester choices while the typed query's answer is pending", () => {
  const figures = titled("DMRGRART", "rougier2014");
  const rules = titled("RUGIER24", "rougier2024");

  function titled(indexedKey: string, citationKey: string): SearchHit {
    return searchHit(indexedKey, indexedKey, citationKey);
  }

  const enter = { type: "keydown", key: "Enter" } as KeyboardEvent;
  const click = { type: "click", button: 0 } as MouseEvent;

  function setup() {
    let note = "";
    const edited = changeSignal();
    const editor = stubService<Editor>("Editor", {
      getValue: () => note,
      posToOffset: ({ ch }: { ch: number }) => ch,
      offsetToPos: (ch: number) => ({ line: 0, ch }),
      replaceRange: (
        text: string,
        from: EditorPosition,
        to: EditorPosition,
      ) => {
        note = note.slice(0, from.ch) + text + note.slice(to.ch);
        edited.notify();
      },
      setCursor: () => {},
    });
    const answers = new Map<string, PromiseWithResolvers<SearchHit[]>>();
    const answerTo = (query: string) => {
      let answer = answers.get(query);
      if (!answer) {
        answer = Promise.withResolvers<SearchHit[]>();
        answers.set(query, answer);
      }
      return answer;
    };
    const record = vi.fn<(key: string, kind: UseKind) => void>();
    const missing: { current: SearchNotice | null } = { current: null };
    const opened: SearchSessionOptions[] = [];
    const suggest = new CitationEditorSuggest(
      stubService<CitationSuggestDeps>("CitationSuggestDeps", {
        app: stubService<App>("App", {}),
        lookup: stubService<CitationSuggestDeps["lookup"]>("ItemLookup", {
          openSession: (options?: SearchSessionOptions) => {
            if (options) opened.push(options);
            return {
              search: (query: string) => answerTo(query).promise,
              missingComponent: () => missing.current,
              close: () => {},
              [Symbol.dispose]: () => {},
            };
          },
        }),
        citationIndex: stubService<CitationSuggestDeps["citationIndex"]>(
          "CitationIndex",
          {
            getDocumentCitationSet: () =>
              Effect.succeed(
                stubService<DocumentCitationSet>("DocumentCitationSet", {
                  citations: [],
                }),
              ),
          },
        ),
        settings: { current: Effect.succeed(defaults) },
        useLedger: stubService<CitationSuggestDeps["useLedger"]>("UseLedger", {
          record: (key, kind) =>
            Effect.sync(() => {
              record(key, kind);
              return { instant: DateTime.makeUnsafe(0), kind };
            }),
        }),
        ...insertDeps((cites: { citationKey: string }[]) =>
          cites.map(({ citationKey }) => `[@${citationKey}]`).join(""),
        ),
      }),
    );
    const shown = new Map<string, Promise<SearchRow[]>>();
    return {
      suggest,
      missing,
      opened,
      editor,
      shown: (query: string) => shown.get(query),
      note: () => note,
      inserted: (text: string) => edited.until(() => note === text),
      record,
      type: (query: string) => {
        note = `[@${query}`;
        const context = stubService<EditorSuggestContext>(
          "EditorSuggestContext",
          {
            file: undefined,
            editor,
            start: { line: 0, ch: 0 },
            end: { line: 0, ch: note.length },
            query,
          },
        );
        suggest.context = context;
        shown.set(query, suggest.getSuggestions(context));
      },
      answer: async (query: string, hits: SearchHit[]) => {
        answerTo(query).resolve(hits);
        await shown.get(query);
      },
      [Symbol.dispose]: () => suggest.close(),
    };
  }

  effectIt.effect(
    "inserts the first row of the typed query's answer when Enter comes before it",
    () =>
      Effect.promise(async () => {
        using h = setup();
        h.type("");
        await h.answer("", [figures, rules]);
        h.type("ten simple");

        h.suggest.selectSuggestion(figures, enter);
        expect(h.note()).toBe("[@ten simple");

        await h.answer("ten simple", [rules, figures]);
        await h.inserted("[@rougier2024]");
        expect(h.record).toHaveBeenCalledWith("RUGIER24", "cited");
      }),
  );

  effectIt.effect(
    "answers with the search component sentence where results would be, and opens the pack in place of a citation",
    () =>
      Effect.promise(async () => {
        const open = vi.fn();
        using h = setup();
        h.missing.current = { status: { kind: "pack-absent" }, open };
        h.type("长江");
        await h.answer("长江", []);
        const rows = await h.shown("长江");

        h.suggest.selectSuggestion(rows![0]!, click);

        expect(rows).toEqual([h.missing.current]);
        expect(open).toHaveBeenCalledOnce();
        expect(h.note()).toBe("[@长江");
        expect(h.record).not.toHaveBeenCalled();
      }),
  );

  effectIt.effect(
    "answers with the sentence that the search index is not complete, and opens the Search index row in place of a citation",
    () =>
      Effect.promise(async () => {
        const open = vi.fn();
        using h = setup();
        h.missing.current = { incomplete: "disk I/O error", open };
        h.type("长江");
        await h.answer("长江", []);
        const rows = await h.shown("长江");

        h.suggest.selectSuggestion(rows![0]!, click);

        expect(rows).toEqual([h.missing.current]);
        expect(open).toHaveBeenCalledOnce();
        expect(h.note()).toBe("[@长江");
        expect(h.record).not.toHaveBeenCalled();
      }),
  );

  effectIt.effect(
    "shows the progress of the local search index in place of results, and asks again for the open query when the index changes",
    () =>
      Effect.promise(async () => {
        using h = setup();
        h.missing.current = { done: 3, total: 7 };
        h.type("长江");
        await h.answer("长江", []);

        expect(await h.shown("长江")).toEqual([{ done: 3, total: 7 }]);
        const trigger = vi.fn(() => true);
        h.suggest.trigger = trigger;
        h.suggest.isOpen = true;
        h.opened[0]?.onIndexChange?.();
        expect(trigger).toHaveBeenCalledWith(h.editor, undefined, true);
        h.suggest.isOpen = false;
        h.opened[0]?.onIndexChange?.();
        expect(trigger).toHaveBeenCalledOnce();
      }),
  );

  effectIt.effect(
    "renders the row of a search component that did not start with its reason's place and the button that opens settings",
    () =>
      Effect.promise(async () => {
        using h = setup();
        h.missing.current = {
          status: { kind: "failed", detail: "library load disallowed" },
          open: vi.fn(),
        };
        h.type("长江");
        await h.answer("长江", []);
        const rows = await h.shown("长江");
        const texts: string[] = [];
        const attributes = new Map<string, string>();
        const el = {
          setAttribute: (name: string, value: string) =>
            attributes.set(name, value),
          createDiv: ({ text }: { text: string }) => texts.push(text),
          createEl: (_tag: string, { text }: { text: string }) =>
            texts.push(text),
        } as unknown as HTMLElement;

        h.suggest.renderSuggestion(rows![0]!, el);

        expect(texts).toEqual([
          m.item_search_component_failed(),
          m.item_search_component_open_settings(),
        ]);
        expect(attributes.get("data-search-component")).toBe("failed");
      }),
  );

  effectIt.effect(
    "opens the pack when Enter comes before an answer that has only the search component sentence",
    () =>
      Effect.promise(async () => {
        const opened = Promise.withResolvers<void>();
        const open = vi.fn(() => opened.resolve());
        using h = setup();
        h.missing.current = { status: { kind: "pack-absent" }, open };
        h.type("");
        await h.answer("", [figures, rules]);
        h.type("长江");

        h.suggest.selectSuggestion(figures, enter);
        await h.answer("长江", []);

        await opened.promise;
        expect(open).toHaveBeenCalledOnce();
        expect(h.note()).toBe("[@长江");
        expect(h.record).not.toHaveBeenCalled();
      }),
  );

  effectIt.effect("drops a click on a row of an earlier query's answer", () =>
    Effect.promise(async () => {
      using h = setup();
      h.type("");
      await h.answer("", [figures, rules]);
      h.type("ten simple");

      h.suggest.selectSuggestion(figures, click);
      h.suggest.selectSuggestion(figures, enter);
      await h.answer("ten simple", [rules, figures]);

      await h.inserted("[@rougier2024]");
      expect(h.record.mock.calls).toEqual([["RUGIER24", "cited"]]);
    }),
  );
});
