import { it as effectIt } from "@effect/vitest";
// @vitest-environment happy-dom
import { DateTime, Effect } from "effect";
import type { App, Editor, Modifier } from "obsidian";
import { TFile } from "obsidian";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { makeItem } from "@zotlit/db/item-fixture";
import { openTestBridge } from "@zotlit/plugin-kernel/__fixtures__/effect-bridge.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import type { ItemLookupHandle } from "@zotlit/plugin-services/obsidian/item-lookup/handle.ts";
import type { SearchHit } from "@zotlit/plugin-services/obsidian/item-lookup/service.ts";
import type { UseKind } from "@zotlit/plugin-services/obsidian/use-ledger/service.ts";
import { lookupAnswer } from "@zotlit/zotero-reads/__fixtures__/citation-lookup.ts";
import type { CitekeyResolution } from "@zotlit/zotero-reads/contract/citation-lookup.ts";
import { DbUnavailable } from "@zotlit/zotero-reads/contract/rpc.ts";

import { InsertCitationModal } from "./insert-modal.ts";
import type { CitationSuggestDeps } from "./register.ts";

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

const FULL_ITEM = makeItem(
  { itemType: "book", citationKey: "doe2024" },
  { key: "ABC123", indexedKey: "ABC123" },
);

function searchHit(): SearchHit {
  return stubService<SearchHit>("SearchHit", {
    item: stubService<SearchHit["item"]>("Item", {
      key: "ABC123",
      indexedKey: "ABC123",
      fields: stubService<SearchHit["item"]["fields"]>("ItemFields", {
        citationKey: "doe2024",
      }),
    }),
  });
}

function makeModal(
  overrides: Partial<Omit<CitationSuggestDeps, "lookup">> & {
    lookup?: Pick<ItemLookupHandle, "openSession">;
  } = {},
  editor: Editor = stubService<Editor>("Editor", {}),
  file: TFile | null = null,
): InsertCitationModal {
  const { lookup = { openSession: vi.fn() }, ...rest } = overrides;
  const deps = stubService<CitationSuggestDeps>("CitationSuggestDeps", {
    app: stubService<App>("App", {}),
    lookup: stubService<CitationSuggestDeps["lookup"]>("ItemLookup", {
      item: async () => FULL_ITEM,
      ...lookup,
    }),
    bridge,
    citationTemplate: stubService<CitationSuggestDeps["citationTemplate"]>(
      "CitationTemplate",
      { renderCitation: vi.fn() },
    ),
    settings: { current: Effect.succeed(defaults) },
    citationLookup: {
      read: () =>
        Effect.succeed(
          lookupAnswer({
            doe2024: {
              kind: "unique",
              item: {
                itemID: 1,
                libraryID: 1,
                key: "ABC123",
                indexedKey: "ABC123",
              },
            },
          }),
        ),
      current: Effect.succeed({
        status: "fresh",
        revision: null,
        stopped: false,
      }),
    },
    useLedger: stubService<CitationSuggestDeps["useLedger"]>("UseLedger", {
      record: () =>
        Effect.succeed({ instant: DateTime.makeUnsafe(0), kind: "cited" }),
    }),
    ...rest,
  });
  return new InsertCitationModal(deps, editor, file);
}

describe("InsertCitationModal keymap", () => {
  function findShiftEnter(
    modal: InsertCitationModal,
  ): ((evt: KeyboardEvent) => boolean | void) | undefined {
    const scope = modal.scope as typeof modal.scope & {
      handlers: {
        modifiers: Modifier[] | null;
        key: string | null;
        func: (evt: KeyboardEvent) => boolean | void;
      }[];
    };
    return scope.handlers.find(
      (h) => h.key === "Enter" && h.modifiers?.includes("Shift"),
    )?.func;
  }

  it("selects the highlighted suggestion when Shift+Enter fires", () => {
    const modal = makeModal();
    const select = vi
      .spyOn(modal, "selectActiveSuggestion")
      .mockImplementation(() => {});
    const evt = { shiftKey: true } as KeyboardEvent;

    const result = findShiftEnter(modal)?.(evt);

    expect(select).toHaveBeenCalledWith(evt);
    expect(result).toBe(false);
  });
});

describe("InsertCitationModal ambiguity", () => {
  effectIt.effect(
    "writes nothing into the note when the Citation Key names several Items",
    () =>
      Effect.promise(async () => {
        const ambiguous: CitekeyResolution = {
          kind: "ambiguous",
          candidates: [
            { itemID: 1, libraryID: 1, key: "DOE2024", indexedKey: "DOE2024" },
            {
              itemID: 2,
              libraryID: 4,
              key: "ROE2025",
              indexedKey: "ROE2025g7",
            },
          ],
        };
        const renderCitation = vi.fn();
        const record = vi.fn<(key: string, kind: UseKind) => void>();
        const replaceRange = vi.fn();
        const editor = stubService<Editor>("Editor", {
          getValue: () => "",
          getCursor: () => ({ line: 0, ch: 0 }),
          getLine: () => "",
          replaceRange,
          setCursor: vi.fn(),
          offsetToPos: (offset: number) => ({ line: 0, ch: offset }),
          posToOffset: () => 0,
        });
        const modal = makeModal(
          {
            citationTemplate: { renderCitation },
            citationLookup: {
              read: () => Effect.succeed(lookupAnswer({ doe2024: ambiguous })),
              current: Effect.succeed({
                status: "fresh",
                revision: null,
                stopped: false,
              }),
            },
            useLedger: {
              record: (key, kind) =>
                Effect.sync(() => {
                  record(key, kind);
                  return { instant: DateTime.makeUnsafe(0), kind };
                }),
            },
          },
          editor,
        );
        const hit = searchHit();

        await modal.onChooseSuggestion(hit, {} as MouseEvent);

        expect(renderCitation).not.toHaveBeenCalled();
        expect(replaceRange).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
      }),
  );
});

describe("InsertCitationModal Uses", () => {
  effectIt.effect("unload cancels insertion without a notice or Use", () =>
    Effect.promise(async () => {
      const started = Promise.withResolvers<void>();
      const renderCitation = vi.fn(() => "[@doe2024]");
      const record = vi.fn<(key: string, kind: UseKind) => void>();
      const draft = editor();
      const modal = makeModal(
        {
          bridge,
          citationTemplate: { renderCitation },
          citationLookup: {
            current: Effect.succeed({
              status: "fresh",
              revision: null,
              stopped: false,
            }),
            read: () =>
              Effect.sync(() => started.resolve()).pipe(
                Effect.andThen(Effect.never),
              ),
          },
          useLedger: {
            record: (key, kind) =>
              Effect.sync(() => {
                record(key, kind);
                return { instant: DateTime.makeUnsafe(0), kind };
              }),
          },
        },
        draft.editor,
      );
      const pending = modal.onChooseSuggestion(searchHit(), {} as MouseEvent);
      await started.promise;
      await bridge[Symbol.asyncDispose]();
      await pending;
      expect(draft.text()).toBe("");
      expect(renderCitation).not.toHaveBeenCalled();
      expect(record).not.toHaveBeenCalled();
    }),
  );

  function editor(value = "") {
    let text = value;
    return {
      editor: stubService<Editor>("Editor", {
        getValue: () => text,
        getCursor: () => ({ line: 0, ch: text.length }),
        getLine: () => text,
        replaceRange: (insert: string) => {
          text += insert;
        },
        setCursor: vi.fn(),
        offsetToPos: (offset: number) => ({ line: 0, ch: offset }),
        posToOffset: () => text.length,
      }),
      text: () => text,
      change: (next: string) => {
        text = next;
      },
    };
  }

  const hit = searchHit();

  effectIt.effect(
    "records the chosen Item after its citation is inserted",
    () =>
      Effect.promise(async () => {
        const draft = editor();
        const record = vi.fn<(key: string, kind: UseKind) => void>();
        const modal = makeModal(
          {
            citationTemplate: { renderCitation: () => "[@doe2024]" },
            useLedger: {
              record: (key, kind) =>
                Effect.sync(() => {
                  record(key, kind);
                  return { instant: DateTime.makeUnsafe(0), kind };
                }),
            },
          },
          draft.editor,
        );

        await modal.onChooseSuggestion(hit, {} as MouseEvent);

        expect(draft.text()).toBe("[@doe2024]");
        expect(record).toHaveBeenCalledExactlyOnceWith("ABC123", "cited");
      }),
  );

  effectIt.effect(
    "records nothing when the editor changes while citation lookup is pending",
    () =>
      Effect.promise(async () => {
        const draft = editor();
        const record = vi.fn<(key: string, kind: UseKind) => void>();
        const answer = Promise.withResolvers<ReturnType<typeof lookupAnswer>>();
        const modal = makeModal(
          {
            citationTemplate: { renderCitation: () => "[@doe2024]" },
            citationLookup: {
              current: Effect.succeed({
                status: "fresh",
                revision: null,
                stopped: false,
              }),
              read: () => Effect.promise((_signal) => answer.promise),
            },
            useLedger: {
              record: (key, kind) =>
                Effect.sync(() => {
                  record(key, kind);
                  return { instant: DateTime.makeUnsafe(0), kind };
                }),
            },
          },
          draft.editor,
        );

        const choose = modal.onChooseSuggestion(hit, {} as MouseEvent);
        draft.change("new text");
        answer.resolve(
          lookupAnswer({ doe2024: { kind: "unique", item: hit.item } }),
        );
        await choose;

        expect(draft.text()).toBe("new text");
        expect(record).not.toHaveBeenCalled();
      }),
  );

  effectIt.effect("records nothing for an empty rendered citation", () =>
    Effect.promise(async () => {
      const draft = editor();
      const record = vi.fn<(key: string, kind: UseKind) => void>();
      const modal = makeModal(
        {
          citationTemplate: { renderCitation: () => "" },
          useLedger: {
            record: (key, kind) =>
              Effect.sync(() => {
                record(key, kind);
                return { instant: DateTime.makeUnsafe(0), kind };
              }),
          },
        },
        draft.editor,
      );

      await modal.onChooseSuggestion(hit, {} as MouseEvent);

      expect(draft.text()).toBe("");
      expect(record).not.toHaveBeenCalled();
    }),
  );
});

describe("Insert Citation document citations", () => {
  function observe(modal: InsertCitationModal) {
    const refreshed = Promise.withResolvers<void>();
    const renderSuggestions = vi.fn();
    modal.inputEl = document.createElement("input");
    modal.inputEl.addEventListener("input", () => refreshed.resolve());
    modal.chooser = { values: null, renderSuggestions };
    return { refreshed: refreshed.promise, renderSuggestions };
  }

  effectIt.effect(
    "prioritizes resolved citations from the real Citation Index",
    () =>
      Effect.promise(async () => {
        await using index = await createCitationIndexHarness({
          "draft.md": "A source [@doe2024].",
        });
        index.workspace.layoutReady();
        await index.index.bridge.runPromise(index.index.whenIndexed);
        const search = vi.fn().mockResolvedValue([]);
        const modal = makeModal(
          {
            citationIndex: index.runtime.runSync(CitationIndex),
            lookup: {
              openSession: () => ({
                search,
                state: () => ({ _tag: "Ready", updating: false }),
                close() {},
                [Symbol.dispose]() {},
              }),
            },
          },
          stubService<Editor>("Editor", {}),
          index.draft,
        );
        using _close = { [Symbol.dispose]: () => modal.onClose() };
        const { refreshed } = observe(modal);
        modal.onOpen();
        await modal.getSuggestions("");
        await refreshed;
        await modal.getSuggestions("");
        expect(search).toHaveBeenLastCalledWith("", {
          limit: 50,
          cited: [KEY_A],
        });
      }),
  );

  effectIt.effect.each([200, 20_000])(
    "resolves the citekeys of a %i-line note in one Worker request for each open",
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
        const search = vi.fn().mockResolvedValue([]);
        const modal = makeModal(
          {
            citationIndex: index.runtime.runSync(CitationIndex),
            lookup: {
              openSession: () => ({
                search,
                state: () => ({ _tag: "Ready", updating: false }),
                close() {},
                [Symbol.dispose]() {},
              }),
            },
          },
          stubService<Editor>("Editor", {}),
          index.draft,
        );
        using _close = { [Symbol.dispose]: () => modal.onClose() };
        const { refreshed } = observe(modal);
        modal.onOpen();
        await modal.getSuggestions("");
        await refreshed;
        for (const query of ["", "d", "do", "doe"])
          await modal.getSuggestions(query);
        expect(search).toHaveBeenCalledTimes(5);
        expect(search).toHaveBeenLastCalledWith("doe", {
          limit: 50,
          cited: [KEY_A, KEY_B],
        });
        expect(index.db.citedItemsRequests).toBe(1);
        expect(index.db.lookupRequests).toBe(0);
      }),
  );

  const file = new TFile();
  file.path = "Draft.md";
  function setup(read: CitationSuggestDeps["citationIndex"]["citedItems"]) {
    const search = vi.fn().mockResolvedValue([]);
    const modal = makeModal(
      {
        lookup: {
          openSession: () => ({
            search,
            state: () => ({ _tag: "Ready", updating: false }),
            close() {},
            [Symbol.dispose]() {},
          }),
        },
        citationIndex: { citedItems: read },
      },
      stubService<Editor>("Editor", {}),
      file,
    );
    return {
      modal,
      search,
      ...observe(modal),
      [Symbol.dispose]: () => modal.onClose(),
    };
  }

  effectIt.effect("reads once per open and aborts on close", () =>
    Effect.promise(async () => {
      const read = vi.fn(() => Effect.succeed<readonly string[]>(["AAAA2222"]));
      using h = setup(read);
      h.modal.onOpen();
      await h.modal.getSuggestions("");
      await h.refreshed;
      await h.modal.getSuggestions("Paper");
      expect(read).toHaveBeenCalledTimes(1);
      expect(read).toHaveBeenCalledWith(file);
      expect(h.search).toHaveBeenLastCalledWith("Paper", {
        limit: 50,
        cited: ["AAAA2222"],
      });
      h.modal.onClose();
      h.modal.onOpen();
      await h.modal.getSuggestions("");
      expect(read).toHaveBeenCalledTimes(2);
    }),
  );

  effectIt.effect("continues searching after a document read fails", () =>
    Effect.promise(async () => {
      using h = setup(
        vi.fn(() =>
          Effect.fail(DbUnavailable.make({ message: "Index unavailable" })),
        ),
      );
      h.modal.onOpen();
      await h.modal.getSuggestions("");
      expect(h.search).toHaveBeenCalledWith("", { limit: 50, cited: [] });
    }),
  );

  effectIt.effect(
    "drops a pending answer on close and reads the reopened note afresh",
    () =>
      Effect.promise(async () => {
        const read = vi
          .fn()
          .mockReturnValueOnce(Effect.never)
          .mockReturnValue(Effect.succeed<readonly string[]>(["BBBB3333"]));
        using h = setup(read);
        h.modal.onOpen();
        await h.modal.getSuggestions("");
        h.modal.onClose();
        h.modal.onOpen();
        await h.refreshed;
        await h.modal.getSuggestions("");
        expect(read).toHaveBeenCalledTimes(2);
        expect(h.search.mock.calls).toEqual([
          ["", { limit: 50, cited: [] }],
          ["", { limit: 50, cited: ["BBBB3333"] }],
        ]);
      }),
  );

  effectIt.effect(
    "marks the shown rows in place when the query changed before the cited Items arrive",
    () =>
      Effect.promise(async () => {
        const answer = Promise.withResolvers<readonly string[]>();
        using h = setup(() => Effect.promise(() => answer.promise));
        const alpha = { ...searchHit(), cited: false };
        h.search.mockResolvedValue([alpha]);
        h.modal.onOpen();
        h.modal.inputEl.value = "Paper";
        h.modal.chooser.values = await h.modal.getSuggestions("Paper");
        const rendered = Promise.withResolvers<void>();
        h.renderSuggestions.mockImplementation(() => rendered.resolve());
        answer.resolve([alpha.item.indexedKey]);
        await rendered.promise;
        expect(h.renderSuggestions).toHaveBeenCalledOnce();
        expect(h.modal.chooser.values).toEqual([{ ...alpha, cited: true }]);
        expect(h.search).toHaveBeenCalledOnce();
      }),
  );
});
