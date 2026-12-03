import type { CitationKeyResolution } from "#obsidian/citation-index/service.ts";
import { Text } from "@codemirror/state";
import { it as effectIt } from "@effect/vitest";
import { DateTime, Deferred, Effect, Exit } from "effect";
import type {
  App,
  Editor,
  EditorPosition,
  EditorSuggestContext,
  MarkdownFileInfo,
} from "obsidian";
import { TFile } from "obsidian";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { placeInsertion } from "@zotlit/annotations/obsidian/annot-view/async-insert.ts";
import { makeItem } from "@zotlit/db/item-fixture";
import type { WorkspaceShape } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { openTestBridge } from "@zotlit/plugin-kernel/__fixtures__/effect-bridge.ts";
import { captureLogRecords } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { scopedBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import type { EffectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import type { LogRecord } from "@zotlit/plugin-kernel/effect-log.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { buildItemLookup } from "@zotlit/plugin-services/obsidian/item-lookup/__fixtures__.ts";
import type {
  SearchRow,
  SearchTarget,
} from "@zotlit/plugin-services/obsidian/item-lookup/guidance.ts";
import type { SearchSessionOptions } from "@zotlit/plugin-services/obsidian/item-lookup/handle.ts";
import type { SearchState } from "@zotlit/plugin-services/obsidian/item-lookup/search-state.ts";
import type { SearchHit } from "@zotlit/plugin-services/obsidian/item-lookup/service.ts";
import type { UseKind } from "@zotlit/plugin-services/obsidian/use-ledger/service.ts";
import { lookupAnswer } from "@zotlit/zotero-reads/__fixtures__/citation-lookup.ts";
import {
  inProcessClient,
  memoryOpener,
} from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import type { CitekeyResolution } from "@zotlit/zotero-reads/contract/citation-lookup.ts";
import { DbUnavailable } from "@zotlit/zotero-reads/contract/rpc.ts";
import { layerRcRef } from "@zotlit/zotero-reads/worker/connection.ts";

import { CitedItemsAnswer, readCitedItems } from "./cited-items.ts";
import {
  CitationEditorSuggest,
  CitationRenderError,
  resolveCitationInsert,
  resolveCitationTrigger,
} from "./editor-suggest.ts";
import type { CitationSuggestDeps } from "./register.ts";

import { changeSignal } from "#__fixtures__/change-signal.ts";
import {
  createCitationIndexHarness,
  KEY_A,
  KEY_B,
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

function editorChanges() {
  const handlers = new Set<
    (editor: Editor, info: MarkdownFileInfo) => Effect.Effect<void>
  >();
  const workspace: Pick<WorkspaceShape, "onEditorChange"> = {
    onEditorChange: (handler) =>
      Effect.contextWith((context) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            const held = (editor: Editor, info: MarkdownFileInfo) =>
              Effect.provide(handler(editor, info), context);
            handlers.add(held);
            return held;
          }),
          (held) => Effect.sync(() => void handlers.delete(held)),
        ),
      ),
  };
  return {
    workspace,
    listening: () => handlers.size,
    change: (editor: Editor, file: TFile | null) => {
      for (const handler of handlers)
        Effect.runSync(
          handler(
            editor,
            stubService<MarkdownFileInfo>("MarkdownFileInfo", { file }),
          ),
        );
    },
  };
}

function composition() {
  const ended = new Set<EventListenerOrEventListenerObject>();
  const state = { composing: false };
  return {
    state,
    cm: stubService<Editor["cm"]>("EditorView", {
      get compositionStarted() {
        return state.composing;
      },
      contentDOM: stubService<HTMLElement>("contentDOM", {
        addEventListener: (
          _type: string,
          listener: EventListenerOrEventListenerObject,
        ) => {
          ended.add(listener);
        },
        removeEventListener: (
          _type: string,
          listener: EventListenerOrEventListenerObject,
        ) => {
          ended.delete(listener);
        },
      }),
    }),
    listening: () => ended.size,
    end: () => {
      state.composing = false;
      for (const listener of ended)
        if (typeof listener === "function")
          listener(new Event("compositionend"));
    },
  };
}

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

const FULL_ITEM = makeItem(
  { itemType: "book", title: "Read at the pick", citationKey: "abc2024" },
  { key: "ABC123", indexedKey: "ABC123" },
);

const reading = (item: CitationSuggestDeps["lookup"]["item"]) =>
  stubService<CitationSuggestDeps["lookup"]>("ItemLookup", { item });

function insertDeps(
  renderCitation: CitationSuggestDeps["citationTemplate"]["renderCitation"],
  resolved: CitekeyResolution = { kind: "unique", item: UNIQUE_ITEM },
  resolution: CitationKeyResolution = "fresh",
): Pick<
  CitationSuggestDeps,
  "citationTemplate" | "citationLookup" | "bridge" | "lookup"
> {
  return {
    bridge,
    lookup: reading(async () => FULL_ITEM),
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
                DbUnavailable.make({ message: "Citation lookup failed" }),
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
          [{ citationKey: "abc2024", item: FULL_ITEM }],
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
        const boom = new Error("boom");
        const renderCitation = vi.fn(() => {
          throw boom;
        });

        const rejection = resolveCitationInsert(
          insertDeps(renderCitation),
          makeHit("abc2024"),
          "main",
        );

        await expect(rejection).rejects.toThrow("boom");
        await expect(rejection).rejects.toBeInstanceOf(CitationRenderError);
        await expect(rejection).rejects.toHaveProperty("cause", boom);
      }),
  );

  effectIt.effect(
    "reads the Item of the picked row by its Indexed Key, and tells the researcher when Zotero has no such Item now",
    () =>
      Effect.promise(async () => {
        const renderCitation = vi.fn();
        const item = vi.fn(async () => null);

        const outcome = await resolveCitationInsert(
          { ...insertDeps(renderCitation), lookup: reading(item) },
          searchHit("ABC123", "ABC123g7", "abc2024"),
          "main",
        );

        expect(item.mock.calls).toEqual([["ABC123g7"]]);
        expect(renderCitation).not.toHaveBeenCalled();
        expect(outcome).toEqual({
          kind: "notice",
          message: m.notice_protocol_item_not_found(),
        });
      }),
  );

  effectIt.effect(
    "resolves to a no-citekey notice without rendering when the item has none",
    () =>
      Effect.promise(async () => {
        const renderCitation = vi.fn();
        const item = vi.fn(async () => FULL_ITEM);

        const outcome = await resolveCitationInsert(
          { ...insertDeps(renderCitation), lookup: reading(item) },
          makeHit(null),
          "main",
        );

        expect(item).not.toHaveBeenCalled();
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
    editor: stubService<Editor>("Editor", { cm: composition().cm }),
    start: { line: 0, ch: 0 },
    end: { line: 0, ch: 2 },
    query: "",
  } satisfies EditorSuggestContext;

  function setup(
    read: CitationSuggestDeps["citationIndex"]["citedItems"],
    run: EffectBridge = bridge,
  ) {
    const search = vi.fn().mockResolvedValue([]);
    const close = vi.fn();
    const suggest = new CitationEditorSuggest(
      stubService<CitationSuggestDeps>("CitationSuggestDeps", {
        app: stubService<App>("App", {}),
        workspace: editorChanges().workspace,
        lookup: stubService<CitationSuggestDeps["lookup"]>("ItemLookup", {
          openSession: () => ({
            search,
            state: () => ({ _tag: "Ready", updating: false }),
            close,
            [Symbol.dispose]: close,
          }),
        }),
        citationIndex: stubService<CitationSuggestDeps["citationIndex"]>(
          "CitationIndex",
          { citedItems: read },
        ),
        settings: { current: Effect.succeed(defaults) },
        bridge: run,
      }),
    );
    const refreshed = Promise.withResolvers<void>();
    const trigger = vi.fn(() => {
      refreshed.resolve();
      return true;
    });
    const renderSuggestions = vi.fn();
    suggest.context = context;
    suggest.isOpen = true;
    suggest.trigger = trigger;
    suggest.suggestions = {
      values: null,
      renderSuggestions,
      useSelectedItem: () => {},
    };
    return {
      suggest,
      search,
      trigger,
      refreshed: refreshed.promise,
      renderSuggestions,
      [Symbol.dispose]: () => suggest.close(),
    };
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
        index.workspace.layoutReady();
        await index.index.bridge.runPromise(index.index.whenIndexed);
        using h = setup(index.runtime.runSync(CitationIndex).citedItems);
        await h.suggest.getSuggestions({ ...context, file: index.draft });
        await h.refreshed;
        await h.suggest.getSuggestions({ ...context, file: index.draft });
        expect(h.search).toHaveBeenLastCalledWith("", {
          limit: 50,
          cited: [KEY_A],
        });
      }),
  );

  effectIt.effect.each([200, 20_000])(
    "resolves the citekeys of a %i-line note in one Worker request for each session",
    (lines) =>
      Effect.promise(async () => {
        await using index = await createCitationIndexHarness({
          "draft.md": [
            "[@doe2024] [@roe2025; @doe2024] @nobody2020",
            ...Array.from(
              { length: lines - 1 },
              (_, line) => `Line ${line} cites @filler${line}.`,
            ),
          ].join("\n"),
        });
        index.workspace.layoutReady();
        await index.index.bridge.runPromise(index.index.whenIndexed);
        index.db.lookupRequests = 0;
        index.db.citedItemsRequests = 0;
        using h = setup(index.runtime.runSync(CitationIndex).citedItems);
        const open = { ...context, file: index.draft };
        await h.suggest.getSuggestions(open);
        await h.refreshed;
        for (const query of ["", "d", "do", "doe"])
          await h.suggest.getSuggestions({ ...open, query });
        expect(h.search).toHaveBeenCalledTimes(5);
        expect(h.search).toHaveBeenLastCalledWith("doe", {
          limit: 50,
          cited: [KEY_A, KEY_B],
        });
        expect(index.db.citedItemsRequests).toBe(1);
        expect(index.db.lookupRequests).toBe(0);
      }),
  );

  effectIt.effect("reads once per dropdown", () =>
    Effect.promise(async () => {
      const read = vi.fn(() =>
        Effect.succeed<readonly string[]>(["AAAA2222", "BBBB3333g2"]),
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
        const document = Promise.withResolvers<readonly string[]>();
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
            workspace: editorChanges().workspace,
            lookup,
            citationIndex: stubService<CitationSuggestDeps["citationIndex"]>(
              "CitationIndex",
              {
                citedItems: () => Effect.promise((_signal) => document.promise),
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
        document.resolve([]);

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
      const pending = readCitedItems(
        {
          bridge,
          citationIndex: {
            citedItems: () => {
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
      const error = DbUnavailable.make({ message: "Index unavailable" });
      using h = setup(vi.fn(() => Effect.fail(error)));
      await h.suggest.getSuggestions(context);
      expect(h.search).toHaveBeenCalledWith("", { limit: 50, cited: [] });
    }),
  );

  effectIt.effect("answers no cited Items and logs a failed read", () =>
    Effect.promise(async () => {
      using logs = captureLogRecords();
      const error = DbUnavailable.make({ message: "Index unavailable" });
      const cited = await readCitedItems(
        { bridge, citationIndex: { citedItems: () => Effect.fail(error) } },
        file,
        new AbortController().signal,
      );
      expect(cited).toEqual([]);
      expect(suggestDebug(logs.records)).toEqual([{ reason: "failed", error }]);
    }),
  );

  effectIt.effect("answers no cited Items and logs an aborted read", () =>
    Effect.promise(async () => {
      using logs = captureLogRecords();
      const controller = new AbortController();
      const pending = readCitedItems(
        { bridge, citationIndex: { citedItems: () => Effect.never } },
        file,
        controller.signal,
      );
      controller.abort();
      expect(await pending).toEqual([]);
      expect(suggestDebug(logs.records)).toEqual([{ reason: "aborted" }]);
    }),
  );

  effectIt.effect(
    "shows the rows before a slow read of the cited Items and searches again when it arrives",
    () =>
      Effect.gen(function* () {
        const run = yield* scopedBridge;
        const answer = yield* Deferred.make<readonly string[]>();
        using h = setup(() => Deferred.await(answer), run);
        const alpha = {
          ...searchHit("AAAA2222", "AAAA2222", "a"),
          cited: false,
        };
        h.search.mockResolvedValueOnce([alpha]);
        const rows = yield* Effect.promise(() =>
          h.suggest.getSuggestions(context),
        );
        expect(rows).toEqual([alpha]);
        expect(h.search).toHaveBeenCalledExactlyOnceWith("", {
          limit: 50,
          cited: [],
        });
        yield* Deferred.succeed(answer, ["AAAA2222"]);
        yield* Effect.promise(() => h.refreshed);
        yield* Effect.promise(() => h.suggest.getSuggestions(context));
        expect(h.search).toHaveBeenLastCalledWith("", {
          limit: 50,
          cited: ["AAAA2222"],
        });
        expect(h.renderSuggestions).not.toHaveBeenCalled();
      }),
  );

  effectIt.effect(
    "marks the shown rows in place when the selection moved before the cited Items arrive",
    () =>
      Effect.gen(function* () {
        const run = yield* scopedBridge;
        const answer = yield* Deferred.make<readonly string[]>();
        using h = setup(() => Deferred.await(answer), run);
        const alpha = {
          ...searchHit("AAAA2222", "AAAA2222", "a"),
          cited: false,
        };
        const beta = {
          ...searchHit("BBBB3333", "BBBB3333", "b"),
          cited: false,
        };
        h.search.mockResolvedValueOnce([alpha, beta]);
        const rows = yield* Effect.promise(() =>
          h.suggest.getSuggestions(context),
        );
        h.suggest.suggestions.values = rows;
        h.suggest.onSelectedChange(beta, {
          type: "keydown",
          key: "ArrowDown",
        } as KeyboardEvent);
        const rendered = yield* Deferred.make<void>();
        h.renderSuggestions.mockImplementation(() =>
          Deferred.doneUnsafe(rendered, Exit.void),
        );
        yield* Deferred.succeed(answer, ["BBBB3333"]);
        yield* Deferred.await(rendered);
        expect(h.renderSuggestions).toHaveBeenCalledOnce();
        expect(h.suggest.suggestions.values).toEqual([
          alpha,
          { ...beta, cited: true },
        ]);
        expect(h.trigger).not.toHaveBeenCalled();
        expect(h.search).toHaveBeenCalledOnce();
      }),
  );

  effectIt.effect("drops a cited answer that arrives after a stop", () =>
    Effect.promise(async () => {
      const cited = new CitedItemsAnswer();
      const arrived = vi.fn();
      const reading = cited.start(
        {
          bridge,
          citationIndex: { citedItems: () => Effect.succeed(["AAAA2222"]) },
        },
        file,
        arrived,
      );
      cited.stop();
      await reading;
      expect(arrived).not.toHaveBeenCalled();
      expect(cited.cited).toEqual([]);
    }),
  );
});

describe("Citation Suggester search started at the editor change", () => {
  const alpha = searchHit("AAAA2222", "AAAA2222", "alpha2024");
  const beta = searchHit("BBBB3333", "BBBB3333", "beta2024");

  function setup(lookup?: CitationSuggestDeps["lookup"]) {
    const changes = editorChanges();
    const typed = { line: "[@" };
    const ime = composition();
    const editor = stubService<Editor>("Editor", {
      getCursor: () => ({ line: 0, ch: typed.line.length }),
      getLine: () => typed.line,
      cm: ime.cm,
    });
    const file = new TFile();
    file.path = "Draft.md";
    const searches: { query: string; cited: readonly string[] }[] = [];
    const answers = new Map<string, PromiseWithResolvers<SearchHit[]>>();
    const answerTo = (query: string) => {
      let answer = answers.get(query);
      if (!answer) {
        answer = Promise.withResolvers<SearchHit[]>();
        answers.set(query, answer);
      }
      return answer;
    };
    const opened: SearchSessionOptions[] = [];
    const cited = Promise.withResolvers<readonly string[]>();
    const suggest = new CitationEditorSuggest(
      stubService<CitationSuggestDeps>("CitationSuggestDeps", {
        app: stubService<App>("App", {}),
        workspace: changes.workspace,
        lookup:
          lookup ??
          stubService<CitationSuggestDeps["lookup"]>("ItemLookup", {
            openSession: (options?: SearchSessionOptions) => {
              if (options) opened.push(options);
              return {
                search: (query, opts) => {
                  searches.push({ query, cited: opts?.cited ?? [] });
                  return answerTo(query).promise;
                },
                state: () => ({ _tag: "Ready", updating: false }),
                close: () => {},
                [Symbol.dispose]: () => {},
              };
            },
          }),
        citationIndex: stubService<CitationSuggestDeps["citationIndex"]>(
          "CitationIndex",
          { citedItems: () => Effect.promise(() => cited.promise) },
        ),
        settings: { current: Effect.succeed(defaults) },
        bridge,
      }),
    );
    const refreshed = Promise.withResolvers<void>();
    suggest.isOpen = true;
    suggest.trigger = () => {
      refreshed.resolve();
      return true;
    };
    suggest.suggestions = {
      values: null,
      renderSuggestions: () => {},
      useSelectedItem: () => {},
    };
    const ask = (): Promise<SearchRow[]> => {
      const context = {
        editor,
        file,
        start: { line: 0, ch: 0 },
        end: { line: 0, ch: typed.line.length },
        query: typed.line.slice(2),
      } satisfies EditorSuggestContext;
      suggest.context = context;
      return suggest.getSuggestions(context);
    };
    return {
      suggest,
      changes,
      editor,
      file,
      typed,
      ime,
      opened,
      cited,
      refreshed: refreshed.promise,
      ask,
      queries: () => searches.map(({ query }) => query),
      searches,
      answer: (query: string, hits: SearchHit[]) =>
        answerTo(query).resolve(hits),
      open: async () => {
        const rows = ask();
        answerTo("").resolve([alpha, beta]);
        await rows;
      },
      type: (query: string) => {
        typed.line = `[@${query}`;
        changes.change(editor, file);
      },
      [Symbol.dispose]: () => suggest.close(),
    };
  }

  it("starts the search at the editor change, before Obsidian's 50 ms wait ends, so the Worker stays busy and getSuggestions takes that answer", async () => {
    using h = setup();
    await h.open();
    h.type("a");
    expect(h.queries()).toEqual(["", "a"]);
    const rows = h.ask();
    h.answer("a", [alpha]);
    expect(await rows).toEqual([alpha]);
    expect(h.queries()).toEqual(["", "a"]);
  });

  it("answers the newest key when a faster key replaced the one before", async () => {
    using h = setup();
    await h.open();
    h.type("a");
    h.type("ab");
    const rows = h.ask();
    h.answer("a", [alpha]);
    h.answer("ab", [beta]);
    expect(await rows).toEqual([beta]);
    expect(h.queries()).toEqual(["", "a", "ab"]);
  });

  it("shows the rows of the newest key for a key that it overtook in flight", async () => {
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
    using h = setup(lookup);
    h.cited.resolve([]);
    await h.ask();
    const keys = (rows: SearchRow[]) =>
      rows.map((row) => ("item" in row ? row.item.indexedKey : ""));
    h.type("missing");
    const first = h.ask().then(keys);
    h.type("Alpha");
    const second = h.ask().then(keys);
    expect(await Promise.all([first, second])).toEqual([
      ["ALPHA222"],
      ["ALPHA222"],
    ]);
  });

  it("starts one search for a query that a second change repeats", async () => {
    using h = setup();
    await h.open();
    h.type("a");
    h.changes.change(h.editor, h.file);
    expect(h.queries()).toEqual(["", "a"]);
  });

  it("leaves the marked text of an IME composition to getSuggestions and starts one search for the committed text", async () => {
    using h = setup();
    await h.open();
    h.ime.state.composing = true;
    h.type("y");
    h.type("yan");
    h.type("yanjiu");
    expect(h.queries()).toEqual([""]);
    const marked = h.ask();
    h.answer("yanjiu", [alpha]);
    expect(await marked).toEqual([alpha]);
    h.type("研究");
    h.ime.end();
    expect(h.queries()).toEqual(["", "yanjiu", "研究"]);
    const committed = h.ask();
    h.answer("研究", [beta]);
    expect(await committed).toEqual([beta]);
    expect(h.queries()).toEqual(["", "yanjiu", "研究"]);
  });

  it("starts one search when the committed text arrives after the composition ends", async () => {
    using h = setup();
    await h.open();
    h.ime.state.composing = true;
    h.type("yanjiu");
    h.answer("yanjiu", [alpha]);
    await h.ask();
    h.ime.end();
    h.type("研究");
    expect(h.queries()).toEqual(["", "yanjiu", "研究"]);
  });

  it("starts no search for a committed text that getSuggestions answered as marked text", async () => {
    using h = setup();
    await h.open();
    h.ime.state.composing = true;
    h.type("zhang");
    h.answer("zhang", [alpha]);
    await h.ask();
    h.ime.end();
    expect(h.queries()).toEqual(["", "zhang"]);
  });

  it("drops the search of a key when a composition starts on it", async () => {
    using h = setup();
    await h.open();
    h.type("a");
    h.ime.state.composing = true;
    h.type("an");
    h.answer("a", [alpha]);
    h.answer("an", [beta]);
    expect(await h.ask()).toEqual([beta]);
    expect(h.queries()).toEqual(["", "a", "an"]);
  });

  it("leaves a change in another editor, another note, or a locator to getSuggestions", async () => {
    using h = setup();
    await h.open();
    h.typed.line = "[@a";
    h.changes.change(stubService<Editor>("Editor", {}), h.file);
    h.changes.change(h.editor, new TFile());
    h.type("doe2024, p. 3");
    expect(h.queries()).toEqual([""]);
  });

  it("searches again for a query that differs from the started search", async () => {
    using h = setup();
    await h.open();
    h.type("ab");
    h.typed.line = "[@a";
    h.answer("a", [alpha]);
    h.answer("ab", [beta]);
    expect(await h.ask()).toEqual([alpha]);
    h.typed.line = "[@ab";
    expect(await h.ask()).toEqual([beta]);
    expect(h.queries()).toEqual(["", "ab", "a", "ab"]);
  });

  it("drops the started search when the text leaves the trigger", async () => {
    using h = setup();
    await h.open();
    h.type("a");
    h.typed.line = "plain";
    h.changes.change(h.editor, h.file);
    h.typed.line = "[@a";
    h.answer("a", [alpha]);
    await h.ask();
    expect(h.queries()).toEqual(["", "a", "a"]);
  });

  it("drops the started search when the search state changes", async () => {
    using h = setup();
    await h.open();
    h.type("a");
    h.opened[0]!.onStateChange!();
    h.answer("a", [alpha]);
    await h.ask();
    expect(h.queries()).toEqual(["", "a", "a"]);
  });

  it("drops the started search when the cited Items arrive", async () => {
    using h = setup();
    await h.open();
    h.type("a");
    h.cited.resolve(["AAAA2222"]);
    await h.refreshed;
    h.answer("a", [beta]);
    await h.ask();
    expect(h.searches).toEqual([
      { query: "", cited: [] },
      { query: "a", cited: [] },
      { query: "a", cited: ["AAAA2222"] },
    ]);
  });

  it("listens for editor changes and the composition end only while the suggestions are open", async () => {
    using h = setup();
    expect([h.changes.listening(), h.ime.listening()]).toEqual([0, 0]);
    await h.open();
    expect([h.changes.listening(), h.ime.listening()]).toEqual([1, 1]);
    h.type("a");
    h.suggest.close();
    expect([h.changes.listening(), h.ime.listening()]).toEqual([0, 0]);
    h.answer("a", [alpha]);
    await h.ask();
    expect(h.queries()).toEqual(["", "a", "a"]);
  });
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
      cm: composition().cm,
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
    const state: { current: SearchState } = {
      current: { _tag: "Ready", updating: false },
    };
    const opened: SearchSessionOptions[] = [];
    const targets: SearchTarget[] = [];
    const targetOpened = Promise.withResolvers<void>();
    const suggest = new CitationEditorSuggest(
      stubService<CitationSuggestDeps>("CitationSuggestDeps", {
        ...insertDeps((cites: { citationKey: string }[]) =>
          cites.map(({ citationKey }) => `[@${citationKey}]`).join(""),
        ),
        app: stubService<App>("App", {}),
        workspace: editorChanges().workspace,
        lookup: stubService<CitationSuggestDeps["lookup"]>("ItemLookup", {
          item: async () => FULL_ITEM,
          openSession: (options?: SearchSessionOptions) => {
            if (options) opened.push(options);
            return {
              search: (query: string) => answerTo(query).promise,
              state: () => state.current,
              close: () => {},
              [Symbol.dispose]: () => {},
            };
          },
          open: (target: SearchTarget) => {
            targets.push(target);
            targetOpened.resolve();
          },
        }),
        citationIndex: stubService<CitationSuggestDeps["citationIndex"]>(
          "CitationIndex",
          { citedItems: () => Effect.succeed([]) },
        ),
        settings: { current: Effect.succeed(defaults) },
        useLedger: stubService<CitationSuggestDeps["useLedger"]>("UseLedger", {
          record: (key, kind) =>
            Effect.sync(() => {
              record(key, kind);
              return { instant: DateTime.makeUnsafe(0), kind };
            }),
        }),
      }),
    );
    const shown = new Map<string, Promise<SearchRow[]>>();
    return {
      suggest,
      state,
      targets,
      targetOpened: targetOpened.promise,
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
        using h = setup();
        h.state.current = {
          _tag: "ComponentMissing",
          component: "search-tokenizer",
          cause: { kind: "pack-absent" },
        };
        h.type("长江");
        await h.answer("长江", []);
        const rows = await h.shown("长江");

        h.suggest.selectSuggestion(rows![0]!, click);

        expect(rows?.map((row) => "item" in row)).toEqual([false]);
        expect(h.targets).toEqual([{ kind: "pack-page" }]);
        expect(h.note()).toBe("[@长江");
        expect(h.record).not.toHaveBeenCalled();
      }),
  );

  effectIt.effect(
    "asks again for the open query when the state of search changes, while the suggest is open",
    () =>
      Effect.promise(async () => {
        using h = setup();
        h.state.current = { _tag: "Building", done: 3, total: 7 };
        h.type("长江");
        await h.answer("长江", []);
        const trigger = vi.fn(() => true);
        h.suggest.trigger = trigger;
        h.suggest.isOpen = true;
        h.opened[0]?.onStateChange?.();
        expect(trigger).toHaveBeenCalledWith(h.editor, undefined, true);
        h.suggest.isOpen = false;
        h.opened[0]?.onStateChange?.();
        expect(trigger).toHaveBeenCalledOnce();
      }),
  );

  effectIt.effect(
    "opens the pack when Enter comes before an answer that has only the search component sentence",
    () =>
      Effect.promise(async () => {
        using h = setup();
        h.state.current = {
          _tag: "ComponentMissing",
          component: "search-tokenizer",
          cause: { kind: "pack-absent" },
        };
        h.type("");
        await h.answer("", [figures, rules]);
        h.type("长江");

        h.suggest.selectSuggestion(figures, enter);
        await h.answer("长江", []);

        await h.targetOpened;
        expect(h.targets).toEqual([{ kind: "pack-page" }]);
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
