import type { CitationPopoverFixtureDeps } from "#__fixtures__/citation-popover.ts";
import type { DocumentCitations } from "#obsidian/citation-text/service.ts";
import type { BibliographyRenderResult } from "#obsidian/pandoc/render-cache.ts";
import type { Layer } from "effect";
import { Effect } from "effect";
// @vitest-environment happy-dom
import { Logger, References, Stream } from "effect";
import type { HoverParent } from "obsidian";
import { TFile } from "obsidian";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createFixtureSchema } from "@zotlit/db-testing";
import { createClient } from "@zotlit/db/client/node";
import { MemoryMetadataCache } from "@zotlit/obsidian-kit/__fixtures__/obsidian-metadata-cache.ts";
import { MemoryVault } from "@zotlit/obsidian-kit/__fixtures__/obsidian-vault.ts";
import { testEvents } from "@zotlit/plugin-kernel/__fixtures__/event-stream.ts";
import { LogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import {
  lookupAnswer,
  lookupForWorks,
} from "@zotlit/zotero-reads/__fixtures__/citation-lookup.ts";
import {
  CLEAR_WORKS_SQL,
  inProcessReadsService,
  seedWorksSql,
  sharedClientOpener,
  worksSql,
} from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import type { SeededWork } from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import { CitationLookupAnswer } from "@zotlit/zotero-reads/contract/citation-lookup.ts";
import type { AnnotationParent } from "@zotlit/zotero-reads/contract/citation-lookup.ts";
import type { CitekeyResolution } from "@zotlit/zotero-reads/contract/citation-lookup.ts";

import type { WorkHoverRequest } from "./service.ts";
import type { PopoverPart } from "./visits.ts";

import { annotationRows } from "#__fixtures__/citation-index/annotations.ts";
import { createCitationIndexHarness } from "#__fixtures__/citation-index/test-harness.ts";
import { citationPopoverFixture } from "#__fixtures__/citation-popover.ts";
import { profileReader } from "#__fixtures__/profiles.ts";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

async function cardOf(hoverParent: HoverParent): Promise<HTMLElement> {
  vi.advanceTimersByTime(300);
  return vi.waitFor(() => {
    expect(hoverParent.hoverPopover).not.toBeNull();
    return hoverParent.hoverPopover!.hoverEl;
  });
}

async function drawnCardOf(hoverParent: HoverParent): Promise<HTMLElement> {
  const card = await cardOf(hoverParent);
  await vi.waitFor(() => expect(card.textContent).not.toBe(""));
  return card;
}

const opened: AsyncDisposable[] = [];
afterEach(async () => {
  for (const reads of opened.splice(0)) await reads[Symbol.asyncDispose]();
});

function reads(works: readonly SeededWork[] = []) {
  const client = createClient(":memory:");
  createFixtureSchema(client.$client);
  client.$client.exec(seedWorksSql(works));
  const service = inProcessReadsService(sharedClientOpener(client));
  const stub = {
    state:
      "ready" as import("@zotlit/zotero-reads/client/service.ts").ZoteroReadsState["state"],
    current: Effect.sync(
      (): import("@zotlit/zotero-reads/client/service.ts").ZoteroReadsState => ({
        state: stub.state,
        error: null,
        moved: false,
        dbFileMissing: false,
        activeReadMode: null,
      }),
    ),
    get ready() {
      return service.ready;
    },
    get reads() {
      return service.reads;
    },
    acquireRead: () => service.acquireRead(),
    holds(next: readonly SeededWork[]) {
      client.$client.exec(`${CLEAR_WORKS_SQL}\n${worksSql(next)}`);
    },
    lock() {
      client.$client.exec("alter table items rename to lockedItems");
    },
    unlock() {
      client.$client.exec("alter table lockedItems rename to items");
    },
    async [Symbol.asyncDispose]() {
      await service[Symbol.asyncDispose]();
      client.$client.close();
    },
  };
  opened.push(stub);
  return stub;
}

const NOTE = Object.assign(new TFile(), { path: "note.md" });

const emptyText = (): DocumentCitations => ({
  formatted: new Map(),
  entrySerials: false,
  summaries: new Map(),
  lookup: lookupForWorks(new Map([["ghost", null]])),
  literalWorks: new Map(),
});

function harness(
  read: () => Promise<DocumentCitations | null>,
  { parent = null }: { parent?: AnnotationParent | null } = {},
) {
  let file: TFile | null = NOTE;
  const metadataCache = new MemoryMetadataCache();
  const citationText = { read: vi.fn(read) };
  const readLookup = vi.fn(
    async ({ citekeys }: { citekeys: readonly string[] }) =>
      lookupAnswer(
        Object.fromEntries(
          citekeys.map((citekey) => [citekey, { kind: "missing" as const }]),
        ),
      ),
  );
  const popover = citationPopoverFixture({
    host: {
      vault: MemoryVault.with({
        getFileByPath: () => file,
      }),
      metadataCache,
    },
    db: reads(),
    citationLookup: {
      read: ({ annotationKeys = [] }) => {
        if (annotationKeys.length === 0)
          throw new Error("Document fills use their one document answer");
        return Promise.resolve(
          new CitationLookupAnswer({
            revision: "r1",
            citekeys: new Map(),
            indexedKeys: new Map(),
            annotationKeys: new Map(annotationKeys.map((key) => [key, parent])),
          }),
        );
      },
      status: "fresh",
      changed: Stream.empty,
      "status-changed": Stream.empty,
    },
    citationIndex: {
      getDocumentCitationSet: async (
        _file: unknown,
        { include }: { include: { citekeys: readonly string[] } },
      ) => ({
        occurrences: [],
        citations: [],
        errors: [],
        sources: new Map(),
        lookup: await readLookup(include),
      }),
    },
    libraryScope: { current: [] },
    citationText,
    profile: profileReader(),
    bibliographyRender: {
      vaultPresentation: { styleId: null, locale: null },
      changed: Stream.empty,
      settled: Stream.empty,
      invalidated: Stream.empty,
      "style-missing": Stream.empty,
      render: () =>
        Promise.resolve({
          kind: "held" as const,
          key: "empty",
          record: {
            value: { entries: [], hasEntryMarkers: false },
            status: "fresh" as const,
            settled: Promise.resolve({ entries: [], hasEntryMarkers: false }),
          },
        }),
    },
  });
  const { service, runtime } = popover;
  const show = (): HoverParent => {
    const hoverParent: HoverParent = { hoverPopover: null };
    runtime.runSync(
      service.show({
        event: new MouseEvent("mouseover"),
        hoverParent,
        sourcePath: NOTE.path,
        targetEl: document.body.createSpan(),
        works: [{ citekey: "ghost" }],
        shown: {
          citation: {
            source: "[@ghost]",
            keys: [{ citekey: "ghost", start: 1, end: 7 }],
          },
          at: { kind: "offset", start: 0 },
        },
        open: vi.fn(),
      }),
    );
    return hoverParent;
  };
  const showWork = (
    work: WorkHoverRequest["work"],
    lead: (part: PopoverPart) => void,
  ): { hoverParent: HoverParent; read: Promise<void> } => {
    const hoverParent: HoverParent = { hoverPopover: null };
    const read = runtime.runPromise(
      service.showWork({
        event: new MouseEvent("mouseover"),
        hoverParent,
        targetEl: document.body.createSpan(),
        work,
        open: vi.fn(),
        lead,
      }),
    );
    return { hoverParent, read };
  };
  return {
    citationText,
    readLookup,
    showWork,
    removeSource() {
      file = null;
      metadataCache.delete(NOTE);
    },
    show,
    [Symbol.asyncDispose]: () => popover[Symbol.asyncDispose](),
  };
}

describe("Citation Popover citation text", () => {
  it("fills a newly typed hovered key from the same answer as document membership", async () => {
    await using run = harness(() => Promise.resolve(null));

    const card = await drawnCardOf(run.show());

    expect(run.citationText.read).toHaveBeenCalledOnce();
    expect(run.readLookup).toHaveBeenCalledWith({ citekeys: ["ghost"] });
    expect(
      card.querySelector('[data-citation-popover-block="ghost"]')!.textContent,
    ).toBe(m.references_citekey_unresolved({ citekey: "ghost" }));
    expect(card.querySelector("[data-citation-popover-note]")).toBeNull();
  });

  it("draws the text the read settled on rather than what stood at the hover", async () => {
    const settled = Promise.withResolvers<DocumentCitations | null>();
    await using run = harness(() => settled.promise);
    const card = await cardOf(run.show());
    await vi.waitFor(() =>
      expect(run.citationText.read).toHaveBeenCalledOnce(),
    );
    expect(card.textContent).toBe("");

    settled.resolve(noteText("settled note"));

    await vi.waitFor(() =>
      expect(
        card.querySelector("[data-citation-popover-note]")?.firstElementChild
          ?.textContent,
      ).toBe("settled note"),
    );
  });
});

describe("Citation Popover lead", () => {
  it("draws the lead above what the read found, and draws it again in place", async () => {
    await using run = harness(() => Promise.resolve(null));
    let part: PopoverPart | undefined;
    const hover = run.showWork(
      { kind: "item", indexedKey: "ABCD2345" },
      (given) => {
        part = given;
        given.draw("The annotation");
      },
    );

    await hover.read;
    const card = await cardOf(hover.hoverParent);
    const entries = card.querySelector('[role="status"]');
    expect(entries?.textContent).toBe(m.citation_popover_item_unavailable());
    expect(card.textContent).toBe(
      `The annotation${m.citation_popover_item_unavailable()}`,
    );

    part!.draw("The edited annotation");
    expect(card.textContent).toBe(
      `The edited annotation${m.citation_popover_item_unavailable()}`,
    );
    expect(card.querySelector('[role="status"]')).toBe(entries);
  });

  it.each([
    ["the library holds no such Annotation", null],
    [
      "the Annotation's PDF has no Item",
      { indexedKey: "STANDALO", citekey: null },
    ],
  ])("keeps the lead alone where %s", async (_case, parent) => {
    await using run = harness(() => Promise.resolve(null), { parent });
    const hover = run.showWork(
      { kind: "annotation", annotationKey: "ABCD2345" },
      (part) => part.draw("The annotation"),
    );

    await hover.read;
    const card = await cardOf(hover.hoverParent);
    expect(card.textContent).toBe("The annotation");
    expect(card.isConnected).toBe(true);
  });
});

function noteText(note: string): DocumentCitations {
  return {
    ...emptyText(),
    formatted: new Map([
      [
        "[@ghost]",
        [
          {
            start: 0,
            text: {
              content: [
                { t: "Note", c: [{ t: "Para", c: [{ t: "Str", c: note }] }] },
              ],
              citations: [{ id: "ghost", mode: "normal" }],
            },
            serials: [],
          },
        ],
      ],
    ]),
  };
}

describe("source-less Citation Popover", () => {
  it("shows an uncited Item without a citation key under the vault presentation", async () => {
    const readBibliography = vi.fn(async () => ({
      entries: [
        {
          id: "ABCD2345",
          marker: [{ t: "Str", c: "[1]" }],
          content: [{ t: "Str", c: "Formatted alpha" }],
        },
      ],
      hasEntryMarkers: true,
    }));
    await using popover = citationPopoverFixture({
      host: {},
      db: reads([{ itemID: 1, key: "ABCD2345", title: "Alpha kernels" }]),
      citationLookup: {
        status: "pending",
        changed: Stream.empty,
        "status-changed": Stream.empty,
      },
      libraryScope: { current: [] },
      profile: profileReader(),
      bibliographyRender: {
        readBibliography,
        changed: Stream.empty,
        settled: Stream.empty,
        invalidated: Stream.empty,
        "style-missing": Stream.empty,
      },
    });

    const hoverParent: HoverParent = { hoverPopover: null };
    const open = vi.fn();
    void Promise.resolve(
      popover.runtime.runPromise(
        popover.service.showWork({
          event: new MouseEvent("mouseover"),
          hoverParent,
          targetEl: document.body.createSpan(),
          work: { kind: "item", indexedKey: "ABCD2345" },
          open,
        }),
      ),
    ).catch(() => {});

    const card = await drawnCardOf(hoverParent);
    expect(card.querySelectorAll("[data-citation-popover-block]")).toHaveLength(
      1,
    );
    const block = card.querySelector('[data-citation-popover-block=""]')!;
    expect(block.textContent).toBe("Formatted alpha");
    expect(card.querySelector("[data-citation-popover-note]")).toBeNull();
    expect(readBibliography.mock.calls[0]).toEqual([
      [expect.objectContaining({ title: "Alpha kernels" })],
      { signal: expect.any(AbortSignal) },
    ]);
    block
      .querySelector<HTMLElement>(`[aria-label="${m.references_open_note()}"]`)!
      .click();
    await vi.waitFor(() =>
      expect(open).toHaveBeenCalledExactlyOnceWith("ABCD2345", false),
    );
  });
});

function captureWarnings() {
  const warnings: {
    message: unknown;
    category: readonly string[];
    annotations: Readonly<Record<string, unknown>>;
  }[] = [];
  const logs: Layer.Layer<never> = Logger.layer([
    Logger.make(({ logLevel, message, fiber }) => {
      if (logLevel !== "Warn") return;
      warnings.push({
        message: Array.isArray(message) ? message[0] : message,
        category: fiber.getRef(LogCategory),
        annotations: fiber.getRef(References.CurrentLogAnnotations),
      });
    }),
  ]);
  return { warnings, logs };
}

function workHarness(options: { logs?: Layer.Layer<never> } = {}) {
  const events = testEvents<Record<string, () => void>>([
    "changed",
    "status-changed",
    "invalidated",
  ]);

  const db = reads();
  const citationLookup = {
    status: "fresh" as "pending" | "fresh" | "failed",
    resolveCitekey: vi.fn<() => CitekeyResolution>(() => ({
      kind: "missing",
    })),
    read: vi.fn(async ({ citekeys }: { citekeys: readonly string[] }) =>
      lookupAnswer(
        Object.fromEntries(
          citekeys.map((citekey) => [citekey, citationLookup.resolveCitekey()]),
        ),
      ),
    ),
    ...events.streams,
  };
  const readBibliography = vi.fn<
    () => Promise<BibliographyRenderResult | null>
  >(async () => null);
  const open = vi.fn();
  const showInLibrary = vi.fn();
  const popover = citationPopoverFixture(
    {
      host: {},
      db,
      citationLookup,
      libraryScope: { current: [] },
      showInLibrary,
      profile: profileReader(),
      bibliographyRender: { readBibliography, ...events.streams },
    },
    options,
  );
  const { service, runtime } = popover;
  const parent: HoverParent = { hoverPopover: null };
  let latest = parent;
  return {
    db,
    citationLookup,
    readBibliography,
    open,
    showInLibrary,
    emit(event: string) {
      events.emit(event);
    },
    show(
      work: WorkHoverRequest["work"] = { kind: "item", indexedKey: "ABCD2345" },
    ) {
      const hoverParent: HoverParent = { hoverPopover: null };
      latest = hoverParent;
      void Promise.resolve(
        runtime.runPromise(
          service.showWork({
            event: new MouseEvent("mouseover"),
            hoverParent,
            targetEl: document.body.createSpan(),
            work,
            open,
          }),
        ),
      ).catch(() => {});
    },
    showUnder(work: WorkHoverRequest["work"]): Promise<void> {
      latest = parent;
      return runtime.runPromise(
        service.showWork({
          event: new MouseEvent("mouseover"),
          hoverParent: parent,
          targetEl: document.body.createSpan(),
          work,
          open,
        }),
      );
    },
    shown(): Promise<HTMLElement> {
      return drawnCardOf(latest);
    },
    [Symbol.asyncDispose]: () => popover[Symbol.asyncDispose](),
  };
}

describe("source-less lookup states", () => {
  it("keeps delivered content and reports failed freshness when a lookup refresh fails", async () => {
    await using run = workHarness();
    run.db.holds([{ itemID: 1, key: "ABCD2345", title: "Alpha kernels" }]);
    run.citationLookup.resolveCitekey.mockReturnValue({
      kind: "unique",
      item: {
        itemID: 1,
        libraryID: 1,
        key: "ABCD2345",
        indexedKey: "ABCD2345",
      },
    });
    run.show({ kind: "citekey", citekey: "doe2024" });
    const card = await run.shown();
    expect(card.textContent).toContain("Alpha kernels");
    run.citationLookup.read.mockRejectedValue(new Error("worker unavailable"));
    run.emit("changed");
    await vi.waitFor(async () => {
      const content = await run.shown();
      expect(content.textContent).toContain("Alpha kernels");
      expect(
        content.querySelector('[data-citation-lookup-status="failed"]'),
      ).not.toBeNull();
    });
    expect(card.isConnected).toBe(true);
  });

  it("reports a failed citation read as database unavailable", async () => {
    await using run = workHarness();
    run.citationLookup.read.mockRejectedValueOnce(
      new Error("worker unavailable"),
    );
    run.show({ kind: "citekey", citekey: "doe2024" });
    expect((await run.shown()).textContent).toBe(
      m.citation_popover_database_unavailable(),
    );
    expect(run.citationLookup.read).toHaveBeenCalledWith({
      citekeys: ["doe2024"],
      indexedKeys: [],
      annotationKeys: [],
    });
  });

  it("distinguishes an unavailable database from an absent exact Item", async () => {
    await using run = workHarness();
    run.db.state = "degraded";
    run.show();
    const element = await run.shown();
    expect(element.textContent).toBe(m.citation_popover_database_unavailable());
    expect(element.querySelector("[data-citation-popover-actions]")).toBeNull();

    run.db.state = "ready";
    run.emit("invalidated");
    await vi.waitFor(async () => {
      expect((await run.shown()).textContent).toBe(
        m.citation_popover_item_unavailable(),
      );
    });
    expect(element.isConnected).toBe(true);
  });
});

describe("source-less Citation Key refresh", () => {
  it("refreshes pending, missing, unique, and ambiguous results while open", async () => {
    await using run = workHarness();
    run.citationLookup.status = "pending";
    run.show({ kind: "citekey", citekey: "doe2024" });
    expect((await run.shown()).textContent).toBe(
      m.references_citekey_pending({ citekey: "doe2024" }),
    );

    run.citationLookup.status = "fresh";
    run.citationLookup.resolveCitekey.mockReturnValue({ kind: "missing" });
    run.emit("changed");
    await vi.waitFor(async () =>
      expect((await run.shown()).textContent).toBe(
        m.references_citekey_unresolved({ citekey: "doe2024" }),
      ),
    );

    run.db.holds([
      {
        itemID: 1,
        key: "ABCD2345",
        title: "Alpha kernels",
        citationKey: "doe2024",
      },
    ]);
    const item = {
      itemID: 1,
      libraryID: 1,
      key: "ABCD2345",
      indexedKey: "ABCD2345",
    };
    run.citationLookup.resolveCitekey.mockReturnValue({ kind: "unique", item });
    run.emit("changed");
    await vi.waitFor(async () =>
      expect((await run.shown()).textContent).toContain("Alpha kernels"),
    );
    expect(
      (await run.shown()).querySelector("[data-citation-popover-actions]"),
    ).not.toBeNull();

    run.citationLookup.resolveCitekey.mockReturnValue({
      kind: "ambiguous",
      candidates: [
        item,
        { ...item, key: "EFGH6789", indexedKey: "EFGH6789", itemID: 2 },
      ],
    });
    run.emit("changed");
    await vi.waitFor(async () =>
      expect((await run.shown()).textContent).toContain(
        m.references_citekey_ambiguous({ citekey: "doe2024" }),
      ),
    );
    expect(
      (await run.shown()).querySelector("[data-citation-popover-actions]"),
    ).toBeNull();
  });
});

describe("source-less Item actions", () => {
  it("keeps the displayed Item identity and reports deletion before an action", async () => {
    await using run = workHarness();
    run.db.holds([
      {
        itemID: 1,
        key: "ABCD2345",
        title: "Alpha kernels",
        citationKey: "shared2024",
      },
    ]);
    run.show();
    const element = await run.shown();
    element
      .querySelector<HTMLButtonElement>(
        `[aria-label="${m.references_open_note()}"]`,
      )!
      .click();
    await vi.waitFor(() =>
      expect(run.open).toHaveBeenCalledExactlyOnceWith("ABCD2345", false),
    );

    run.open.mockClear();
    run.show();
    const again = await run.shown();
    run.db.holds([]);
    again
      .querySelector<HTMLButtonElement>(
        `[aria-label="${m.references_open_note()}"]`,
      )!
      .click();
    await vi.waitFor(async () => {
      expect((await run.shown()).textContent).toBe(
        m.citation_popover_item_unavailable(),
      );
    });
    expect(run.open).not.toHaveBeenCalled();
    expect(again.isConnected).toBe(true);
  });
});

describe("Show in Library", () => {
  it("shows the hovered Item in the Library View and closes the popover", async () => {
    await using run = workHarness();
    run.db.holds([{ itemID: 1, key: "ABCD2345", title: "Alpha kernels" }]);
    run.show();
    const card = await run.shown();
    card
      .querySelector<HTMLButtonElement>(
        `[aria-label="${m.library_view_show_in_library()}"]`,
      )!
      .click();

    await vi.waitFor(() =>
      expect(run.showInLibrary).toHaveBeenCalledExactlyOnceWith("ABCD2345"),
    );
    await vi.waitFor(() => expect(card.isConnected).toBe(false));
  });
});

describe("popover failure and lifetime", () => {
  it("keeps a readable Item when the formatting request throws", async () => {
    await using run = workHarness();
    run.db.holds([{ itemID: 1, key: "ABCD2345", title: "Alpha kernels" }]);
    run.readBibliography.mockRejectedValue(new Error("Engine stopped"));
    run.show();
    expect((await run.shown()).textContent).toContain("Alpha kernels");
    expect(
      (await run.shown()).querySelector("[data-citation-popover-actions]"),
    ).not.toBeNull();
  });

  it("closes a document popover when its source is deleted", async () => {
    await using run = harness(() => Promise.resolve(emptyText()));
    const card = await drawnCardOf(run.show());
    run.removeSource();
    await vi.waitFor(() => expect(card.isConnected).toBe(false));
  });
});

describe("popover draw failures", () => {
  it("logs a failure to draw the entries and fails the first read's caller", async () => {
    const errors: {
      message: unknown;
      category: readonly string[];
      annotations: Readonly<Record<string, unknown>>;
    }[] = [];
    const logs: Layer.Layer<never> = Logger.layer([
      Logger.make(({ logLevel, message, fiber }) => {
        if (logLevel !== "Error") return;
        errors.push({
          message: Array.isArray(message) ? message[0] : message,
          category: fiber.getRef(LogCategory),
          annotations: fiber.getRef(References.CurrentLogAnnotations),
        });
      }),
    ]);
    await using run = workHarness({ logs });
    run.db.holds([{ itemID: 1, key: "ABCD2345", title: "Alpha kernels" }]);
    const failure = new Error("draw failed");
    run.readBibliography.mockResolvedValue({
      entries: [
        {
          id: "ABCD2345",
          marker: undefined,
          content: [
            {
              t: "Str",
              get c(): string {
                throw failure;
              },
            },
          ],
        },
      ],
      hasEntryMarkers: false,
    });

    await expect(
      run.showUnder({ kind: "item", indexedKey: "ABCD2345" }),
    ).rejects.toThrow("draw failed");

    expect(errors).toEqual([
      {
        message: "Cannot show the entries of a hovered citation",
        category: ["citation-popover"],
        annotations: { error: failure },
      },
    ]);
  });
});

describe("source-less presentation updates", () => {
  it("keeps the newer work when the pointer moved on before the first was read", async () => {
    await using run = workHarness();
    run.db.holds([
      { itemID: 1, key: "ABCD2345", title: "First work" },
      { itemID: 2, key: "EFGH2345", title: "Second work" },
    ]);
    const first = Promise.withResolvers<BibliographyRenderResult | null>();
    run.readBibliography.mockReturnValueOnce(first.promise);
    const stale = run.showUnder({ kind: "item", indexedKey: "ABCD2345" });
    await vi.waitFor(() => expect(run.readBibliography).toHaveBeenCalledOnce());

    await run.showUnder({ kind: "item", indexedKey: "EFGH2345" });
    expect((await run.shown()).textContent).toContain("Second work");
    first.resolve(null);
    await stale;

    const shown = await run.shown();
    expect(shown.textContent).toContain("Second work");
    expect(shown.textContent).not.toContain("First work");
  });

  it("warns when a source-less read fails", async () => {
    const { warnings, logs } = captureWarnings();
    await using run = workHarness({ logs });
    run.db.holds([{ itemID: 1, key: "ABCD2345", title: "Alpha kernels" }]);
    run.readBibliography.mockRejectedValueOnce(new Error("renderer crashed"));

    await run.showUnder({ kind: "item", indexedKey: "ABCD2345" });

    expect(warnings).toEqual([
      {
        message: "Cannot format source-less Item",
        category: ["citation-popover"],
        annotations: {
          indexedKey: "ABCD2345",
          error: new Error("renderer crashed"),
        },
      },
    ]);
  });

  it("does not warn when a superseded source-less read is aborted", async () => {
    const { warnings, logs } = captureWarnings();
    await using run = workHarness({ logs });
    run.db.holds([
      { itemID: 1, key: "ABCD2345", title: "First work" },
      { itemID: 2, key: "EFGH2345", title: "Second work" },
    ]);
    const first = Promise.withResolvers<BibliographyRenderResult | null>();
    const second = Promise.withResolvers<BibliographyRenderResult | null>();
    run.readBibliography
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);

    const firstHover = run.showUnder({
      kind: "item",
      indexedKey: "ABCD2345",
    });
    await vi.waitFor(() => expect(run.readBibliography).toHaveBeenCalledOnce());
    const secondHover = run.showUnder({
      kind: "item",
      indexedKey: "EFGH2345",
    });

    first.reject(new DOMException("Aborted", "AbortError"));
    second.resolve(null);
    await Promise.all([firstHover, secondHover]);

    expect(warnings).toEqual([]);
  });

  it("retains the new Item data when an older render finishes later", async () => {
    await using run = workHarness();
    const pending = Promise.withResolvers<BibliographyRenderResult | null>();
    run.readBibliography.mockReturnValueOnce(pending.promise);
    run.db.holds([{ itemID: 1, key: "ABCD2345", title: "Old title" }]);
    run.show();
    await vi.waitFor(() => expect(run.readBibliography).toHaveBeenCalledOnce());
    run.db.holds([{ itemID: 1, key: "ABCD2345", title: "Corrected title" }]);
    run.emit("invalidated");
    const card = await run.shown();
    expect(card.textContent).toContain("Corrected title");
    const redraws: MutationRecord[] = [];
    const observer = new MutationObserver((records) => {
      redraws.push(...records);
    });
    observer.observe(card, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
    });
    pending.resolve(null);
    await pending.promise;
    expect((await run.shown()).textContent).toContain("Corrected title");
    expect([...redraws, ...observer.takeRecords()]).toEqual([]);
    observer.disconnect();
  });

  it("recovers from a database read failure without changing exact identity", async () => {
    await using run = workHarness();
    await (await run.db.acquireRead())[Symbol.asyncDispose]();
    run.db.lock();
    run.show();
    expect((await run.shown()).textContent).toBe(
      m.citation_popover_database_unavailable(),
    );
    run.db.unlock();
    run.db.holds([{ itemID: 1, key: "ABCD2345", title: "Recovered Item" }]);
    run.emit("invalidated");
    await vi.waitFor(async () =>
      expect((await run.shown()).textContent).toContain("Recovered Item"),
    );
    expect(run.citationLookup.resolveCitekey).not.toHaveBeenCalled();
  });
});

describe("source-less bibliography revalidation", () => {
  it.each([true, false])(
    "draws the bibliography the read settled on (success: %s)",
    async (success) => {
      await using run = workHarness();
      run.db.holds([{ itemID: 1, key: "ABCD2345", title: "Alpha kernels" }]);
      const settled = Promise.withResolvers<BibliographyRenderResult | null>();
      run.readBibliography.mockReturnValue(settled.promise);
      run.show();
      await vi.waitFor(() => expect(run.readBibliography).toHaveBeenCalled());

      settled.resolve(
        success
          ? {
              entries: [
                {
                  id: "ABCD2345",
                  marker: undefined,
                  content: [{ t: "Str", c: "New bibliography" }],
                },
              ],
              hasEntryMarkers: false,
            }
          : null,
      );

      await vi.waitFor(async () =>
        expect((await run.shown()).textContent).toContain(
          success ? "New bibliography" : "Alpha kernels",
        ),
      );
    },
  );
});

describe("source-less empty bibliography entries", () => {
  it("shows the LETTERS5 summary when the engine returns an empty entry", async () => {
    await using run = workHarness();
    run.db.holds([
      {
        itemID: 5,
        key: "LETTERS5",
        itemType: "letter",
        title: "A letter that records no Venue at all",
        citationKey: "chenLetterNoVenue2015",
        date: "2015",
        creators: [["Mei", "Chen"]],
      },
    ]);
    const bibliography: BibliographyRenderResult = {
      entries: [{ id: "LETTERS5", marker: undefined, content: [] }],
      hasEntryMarkers: false,
    };
    run.readBibliography.mockResolvedValue(bibliography);
    run.show({ kind: "item", indexedKey: "LETTERS5" });
    const element = await run.shown();
    expect(element.textContent).toBe(
      "Chen (2015): A letter that records no Venue at all",
    );
    expect(
      element.querySelector("[data-citation-popover-actions]"),
    ).not.toBeNull();
  });
});

it.each([false, true])(
  "fills a document popover with one source read (ambiguous: %s)",
  async (ambiguous) => {
    await using h = await createCitationIndexHarness(
      { "draft.md": "[@doe2024]" },
      {
        zoteroRows: ambiguous
          ? seedWorksSql([
              {
                itemID: 1,
                key: "ABCD2345",
                citationKey: "doe2024",
                title: "First study",
              },
              {
                itemID: 2,
                key: "EFGH2345",
                citationKey: "doe2024",
                title: "Second study",
              },
            ])
          : annotationRows,
      },
    );
    const showInLibrary = vi.fn();
    await using popover = citationPopoverFixture({
      host: h.host,
      db: h.db,
      services: { citationIndex: h.index, citationLookup: h.lookup },
      libraryScope: h.libraryScope,
      showInLibrary,
      citationText: { read: () => Promise.resolve(null) },
      profile: profileReader(),
      bibliographyRender: {
        vaultPresentation: { styleId: null, locale: null },
        changed: Stream.empty,
        settled: Stream.empty,
        invalidated: Stream.empty,
        "style-missing": Stream.empty,
        render: () => Promise.resolve({ kind: "unavailable" }),
      } satisfies CitationPopoverFixtureDeps["bibliographyRender"],
    });
    const hoverParent: HoverParent = { hoverPopover: null };
    popover.runtime.runSync(
      popover.service.show({
        event: new MouseEvent("mouseover"),
        hoverParent,
        sourcePath: h.draft.path,
        targetEl: document.body.createSpan(),
        works: [{ citekey: "doe2024", indexedKey: "ABCD2345" }],
        shown: {
          citation: {
            source: "[@doe2024]",
            keys: [{ citekey: "doe2024", start: 1, end: 9 }],
          },
          at: { kind: "offset", start: 0 },
        },
        open: () => {},
      }),
    );
    const card = await drawnCardOf(hoverParent);
    expect(card.querySelectorAll("[data-citation-popover-block]")).toHaveLength(
      1,
    );
    const block = card.querySelector(
      '[data-citation-popover-block="doe2024"]',
    )!;
    expect(
      Array.from(
        block.querySelectorAll("li"),
        (candidate) => candidate.firstElementChild?.textContent,
      ),
    ).toEqual(ambiguous ? ["First study", "Second study"] : []);
    expect(
      block.textContent.includes(
        m.references_citekey_ambiguous({ citekey: "doe2024" }),
      ),
    ).toBe(ambiguous);
    expect(
      block.querySelector("[data-citation-popover-actions]") === null,
    ).toBe(ambiguous);
    expect(h.db.itemReads).toBe(1);
    block
      .querySelector<HTMLElement>(
        `[aria-label="${m.library_view_show_in_library()}"]`,
      )
      ?.click();
    await vi.waitFor(() =>
      expect(showInLibrary.mock.calls).toEqual(ambiguous ? [] : [["ABCD2345"]]),
    );
  },
);
