import type { CitationPopoverFixtureDeps } from "#__fixtures__/citation-popover.ts";
import type { CitationPopoverContentProps } from "#desktop/citation-popover/content.tsx";
import type { DocumentCitations } from "#obsidian/citation-text/service.ts";
import type { BibliographyRenderResult } from "#obsidian/pandoc/render-cache.ts";
import type { Layer } from "effect";
import { Effect, Logger, References, Stream } from "effect";
import type { HoverParent } from "obsidian";
import type {
  MouseEvent as ReactMouseEvent,
  ReactElement,
  ReactNode,
} from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createFixtureSchema } from "@zotlit/db-testing";
import { createClient } from "@zotlit/db/client/node";
import { testEvents } from "@zotlit/plugin-kernel/__fixtures__/event-stream.ts";
import { LogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { anyOf } from "@zotlit/shared/__fixtures__/matchers";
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

import type { CitationHoverPopover } from "./popover.ts";
import type { WorkHoverRequest } from "./service.ts";
import type { HoverPopoverFactory } from "./visits.ts";

import { annotationRows } from "#__fixtures__/citation-index/annotations.ts";
import { createCitationIndexHarness } from "#__fixtures__/citation-index/test-harness.ts";
import { citationPopoverFixture } from "#__fixtures__/citation-popover.ts";
import { profileReader } from "#__fixtures__/profiles.ts";
import { CitationPopoverContent } from "#desktop/citation-popover/content.tsx";

const opened: AsyncDisposable[] = [];

afterEach(async () => {
  for (const resource of opened.splice(0)) {
    await resource[Symbol.asyncDispose]();
  }
});

function reads(works: readonly SeededWork[] = []) {
  const client = createClient(":memory:");
  createFixtureSchema(client.$client);
  client.$client.exec(seedWorksSql(works));
  const service = inProcessReadsService(sharedClientOpener(client));
  let state: "ready" | "degraded" = "ready";
  let served = false;
  const stub = {
    get served() {
      return served;
    },
    set served(next: boolean) {
      served = next;
    },
    get state() {
      return state;
    },
    set state(next: "ready" | "degraded") {
      state = next;
    },
    current: Effect.sync(() => ({
      state,
      error: null,
      moved: false,
      dbFileMissing: false,
      activeReadMode: null,
      served,
    })),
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

function sourceLessFixture(
  options: {
    works?: readonly SeededWork[];
    lookup?: CitationPopoverFixtureDeps["citationLookup"];
    readBibliography?: (
      items: unknown,
      options: { signal: AbortSignal },
    ) => Promise<BibliographyRenderResult | null>;
    openPopover?: HoverPopoverFactory;
    logs?: Layer.Layer<never>;
  } = {},
) {
  const events = {
    changed: Stream.empty,
    "status-changed": Stream.empty,
    invalidated: Stream.empty,
  };
  const db = reads(options.works);
  const fixture = citationPopoverFixture(
    {
      host: {},
      db,
      citationLookup: options.lookup ?? { status: "fresh", ...events },
      libraryScope: { current: [] },
      profile: profileReader(),
      bibliographyRender: {
        readBibliography: options.readBibliography,
        ...events,
      },
    },
    { logs: options.logs, openPopover: options.openPopover },
  );
  return { db, fixture };
}

function captureWarnings() {
  const warnings: Array<{
    message: unknown;
    category: readonly string[];
    annotations: Readonly<Record<string, unknown>>;
  }> = [];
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

function captureErrors() {
  const errors: Array<{
    message: unknown;
    category: readonly string[];
    annotations: Readonly<Record<string, unknown>>;
  }> = [];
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
  return { errors, logs };
}

function workRequest(work: WorkHoverRequest["work"]): WorkHoverRequest {
  return {
    event: {} as MouseEvent,
    hoverParent: { hoverPopover: null },
    targetEl: target(),
    work,
    open: () => {},
  };
}

function target(win: Window = {} as Window): HTMLElement {
  return { win } satisfies Partial<HTMLElement> as HTMLElement;
}

describe("source-less Citation Popover reads", () => {
  it("formats an exact Item and keeps its exact identity", async () => {
    const readBibliography = vi.fn(async () => ({
      entries: [
        {
          id: "ABCD2345",
          marker: [{ t: "Str" as const, c: "[1]" }],
          content: [{ t: "Str" as const, c: "Formatted alpha" }],
        },
      ],
      hasEntryMarkers: true,
    }));
    await using run = sourceLessFixture({
      works: [{ itemID: 1, key: "ABCD2345", title: "Alpha kernels" }],
      readBibliography,
    }).fixture;

    const result = await run.readWork(
      workRequest({ kind: "item", indexedKey: "ABCD2345" }),
    );

    expect(result.indexedKey).toBe("ABCD2345");
    expect(result.blocks).toMatchObject([
      {
        kind: "entry",
        content: [{ t: "Str", c: "Formatted alpha" }],
        summary: "Alpha kernels",
      },
    ]);
    expect(readBibliography).toHaveBeenCalledWith(
      [expect.objectContaining({ title: "Alpha kernels" })],
      { signal: anyOf(AbortSignal) },
    );
  });

  it("keeps a pending citekey unresolved without reading the database", async () => {
    await using run = sourceLessFixture({
      lookup: {
        status: "pending",
        changed: Stream.empty,
        "status-changed": Stream.empty,
      },
    }).fixture;

    const result = await run.readWork(
      workRequest({ kind: "citekey", citekey: "doe2024" }),
    );

    expect(result).toMatchObject({
      pending: true,
      blocks: [{ kind: "unresolved", citekey: "doe2024" }],
    });
  });

  it("resolves a unique citekey to its Item", async () => {
    await using run = sourceLessFixture({
      works: [
        {
          itemID: 1,
          key: "ABCD2345",
          citationKey: "doe2024",
          title: "Unique study",
        },
      ],
      lookup: {
        status: "fresh",
        read: async () => lookupForWorks(new Map([["doe2024", "ABCD2345"]])),
      },
    }).fixture;

    const result = await run.readWork(
      workRequest({ kind: "citekey", citekey: "doe2024" }),
    );

    expect(result.indexedKey).toBe("ABCD2345");
    expect(result.blocks).toMatchObject([
      { kind: "entry", citekey: "doe2024", summary: "Unique study" },
    ]);
  });

  it.each([
    ["no parent", null],
    ["a standalone attachment", { indexedKey: "STANDALO", citekey: null }],
  ])("keeps an Annotation lead-only when it has %s", async (_case, parent) => {
    await using run = sourceLessFixture({
      lookup: {
        status: "fresh",
        read: async () =>
          new CitationLookupAnswer({
            revision: "r1",
            citekeys: new Map(),
            indexedKeys: new Map(),
            annotationKeys: new Map([["ABCD2345", parent]]),
          }),
      },
    }).fixture;

    const result = await run.readWork(
      workRequest({ kind: "annotation", annotationKey: "ABCD2345" }),
    );

    expect(result.blocks).toEqual([]);
    expect(result.unavailable).toBeUndefined();
  });

  it("resolves an Annotation to its parent Item", async () => {
    await using run = sourceLessFixture({
      works: [{ itemID: 1, key: "ABCD2345", title: "Parent study" }],
      lookup: {
        status: "fresh",
        read: async () =>
          new CitationLookupAnswer({
            revision: "r1",
            citekeys: new Map(),
            indexedKeys: new Map(),
            annotationKeys: new Map([
              ["ANN00001", { indexedKey: "ABCD2345", citekey: "doe2024" }],
            ]),
          }),
      },
    }).fixture;

    const result = await run.readWork(
      workRequest({ kind: "annotation", annotationKey: "ANN00001" }),
    );

    expect(result.indexedKey).toBe("ABCD2345");
    expect(result.blocks).toMatchObject([
      { kind: "entry", summary: "Parent study" },
    ]);
  });

  it("falls back to the summary when the bibliography omits an entry", async () => {
    await using run = sourceLessFixture({
      works: [{ itemID: 1, key: "ABCD2345", title: "Summary study" }],
      readBibliography: async () => ({ entries: [], hasEntryMarkers: false }),
    }).fixture;

    const result = await run.readWork(
      workRequest({ kind: "item", indexedKey: "ABCD2345" }),
    );

    expect(result.blocks).toMatchObject([
      { kind: "entry", content: null, summary: "Summary study" },
    ]);
  });

  it("reports a failed Citation Key read as database unavailable", async () => {
    await using run = sourceLessFixture({
      lookup: {
        status: "fresh",
        read: async () => Promise.reject(new Error("worker unavailable")),
      },
    }).fixture;

    const result = await run.readWork(
      workRequest({ kind: "citekey", citekey: "doe2024" }),
    );

    expect(result).toMatchObject({ blocks: [], unavailable: "database" });
  });

  it("distinguishes an unavailable database from an absent exact Item", async () => {
    const current = sourceLessFixture();
    await using run = current.fixture;
    current.db.state = "degraded";

    expect(
      await run.readWork(workRequest({ kind: "item", indexedKey: "GONE0001" })),
    ).toMatchObject({ unavailable: "database" });

    current.db.state = "ready";
    expect(
      await run.readWork(workRequest({ kind: "item", indexedKey: "GONE0001" })),
    ).toMatchObject({ unavailable: "item" });
  });

  it("reads an Item while a degraded source still serves a client", async () => {
    const current = sourceLessFixture({
      works: [{ itemID: 1, key: "ABCD2345", title: "Alpha kernels" }],
    });
    await using run = current.fixture;
    current.db.state = "degraded";
    current.db.served = true;

    const result = await run.readWork(
      workRequest({ kind: "item", indexedKey: "ABCD2345" }),
    );

    expect(result).not.toHaveProperty("unavailable");
    expect(result.indexedKey).toBe("ABCD2345");
  });

  it("keeps a readable Item when bibliography formatting fails", async () => {
    const captured = captureWarnings();
    await using run = sourceLessFixture({
      works: [{ itemID: 1, key: "ABCD2345", title: "Readable study" }],
      readBibliography: async () => Promise.reject(new Error("Engine stopped")),
      logs: captured.logs,
    }).fixture;

    const result = await run.readWork(
      workRequest({ kind: "item", indexedKey: "ABCD2345" }),
    );

    expect(result.blocks).toMatchObject([
      { kind: "entry", content: null, summary: "Readable study" },
    ]);
    expect(captured.warnings).toEqual([
      {
        message: "Cannot format source-less Item",
        category: ["citation-popover"],
        annotations: {
          indexedKey: "ABCD2345",
          error: new Error("Engine stopped"),
        },
      },
    ]);
  });
});

describe("document Citation Popover reads", () => {
  it.each([false, true])(
    "uses one Citation Index answer (ambiguous: %s)",
    async (ambiguous) => {
      await using harness = await createCitationIndexHarness(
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
      await using run = citationPopoverFixture({
        host: harness.host,
        db: harness.db,
        services: {
          citationIndex: harness.index,
          citationLookup: harness.lookup,
        },
        libraryScope: harness.libraryScope,
        citationText: { read: () => Promise.resolve(null) },
        profile: profileReader(),
        bibliographyRender: {
          vaultPresentation: { styleId: null, locale: null },
          render: () => Promise.resolve({ kind: "unavailable" }),
        },
      });

      const result = await run.read({
        sourcePath: harness.draft.path,
        works: [{ citekey: "doe2024", indexedKey: "ABCD2345" }],
        shown: {
          citation: {
            source: "[@doe2024]",
            keys: [{ citekey: "doe2024", start: 1, end: 9 }],
          },
          at: { kind: "offset", start: 0 },
        },
      });

      expect(result.blocks).toHaveLength(1);
      expect(result.blocks[0]?.kind).toBe(ambiguous ? "ambiguous" : "entry");
      const candidates =
        result.blocks[0]?.kind === "ambiguous"
          ? result.blocks[0].candidates.map(({ summary }) => summary)
          : [];
      expect(candidates).toEqual(
        ambiguous ? ["First study", "Second study"] : [],
      );
      expect(harness.db.itemReads).toBe(1);
    },
  );

  it("uses the Citation Text that settles after the hover starts", async () => {
    await using harness = await createCitationIndexHarness(
      { "draft.md": "[@doe2024]" },
      { zoteroRows: annotationRows },
    );
    const settled = Promise.withResolvers<DocumentCitations | null>();
    await using run = citationPopoverFixture({
      host: harness.host,
      db: harness.db,
      services: {
        citationIndex: harness.index,
        citationLookup: harness.lookup,
      },
      libraryScope: harness.libraryScope,
      citationText: { read: () => settled.promise },
      profile: profileReader(),
      bibliographyRender: {
        vaultPresentation: { styleId: null, locale: null },
        render: () => Promise.resolve({ kind: "unavailable" }),
      },
    });
    const reading = run.read({
      sourcePath: harness.draft.path,
      works: [{ citekey: "doe2024", indexedKey: "ABCD2345" }],
      shown: {
        citation: {
          source: "[@doe2024]",
          keys: [{ citekey: "doe2024", start: 1, end: 9 }],
        },
        at: { kind: "offset", start: 0 },
      },
    });

    settled.resolve(noteText("settled note"));

    expect(await reading).toMatchObject({
      note: [{ t: "Str", c: "settled note" }],
    });
  });
});

function noteText(note: string): DocumentCitations {
  return {
    formatted: new Map([
      [
        "[@doe2024]",
        [
          {
            start: 0,
            text: {
              content: [
                { t: "Note", c: [{ t: "Para", c: [{ t: "Str", c: note }] }] },
              ],
              citations: [{ id: "doe2024", mode: "normal" }],
            },
            serials: [],
          },
        ],
      ],
    ]),
    entrySerials: false,
    summaries: new Map(),
    lookup: lookupForWorks(new Map([["doe2024", "ABCD2345"]])),
    literalWorks: new Map(),
  };
}

class FakePopover {
  targetEl: HTMLElement;
  readonly draws: ReactNode[] = [];
  readonly callbacks: Array<() => void> = [];
  hidden = false;
  readonly #parent: HoverParent;
  readonly #failure: Error | undefined;

  constructor(parent: HoverParent, targetEl: HTMLElement, failure?: Error) {
    this.#parent = parent;
    this.targetEl = targetEl;
    this.#failure = failure;
    parent.hoverPopover = this as never;
  }

  register(callback: () => void): void {
    this.callbacks.push(callback);
  }

  render(content: ReactNode): boolean {
    if (this.#failure) throw this.#failure;
    this.draws.push(content);
    return true;
  }

  retarget(targetEl: HTMLElement): void {
    this.targetEl = targetEl;
  }

  hide(): void {
    if (this.hidden) return;
    this.hidden = true;
    for (const callback of this.callbacks.splice(0)) callback();
    this.#parent.hoverPopover = null;
  }
}

function findContentProps(
  node: ReactNode,
): CitationPopoverContentProps | undefined {
  if (typeof node !== "object" || node === null) return undefined;
  const element = node as ReactElement<{ children?: ReactNode }>;
  if (element.type === CitationPopoverContent) {
    return element.props as CitationPopoverContentProps;
  }
  const children = Array.isArray(element.props?.children)
    ? element.props.children
    : [element.props?.children];
  const content = children.find(
    (child) =>
      typeof child === "object" &&
      child !== null &&
      (child as ReactElement).type === CitationPopoverContent,
  ) as ReactElement<CitationPopoverContentProps> | undefined;
  return content?.props;
}

function contentProps(node: ReactNode): CitationPopoverContentProps {
  const content = findContentProps(node);
  if (!content)
    throw new Error("the draw contains no Citation Popover content");
  return content;
}

describe("Citation Popover visit coordination", () => {
  it("fails the caller when the presentation boundary rejects a draw", async () => {
    const failure = new Error("draw failed");
    const captured = captureErrors();
    await using run = citationPopoverFixture(
      {
        host: {},
        db: reads([{ itemID: 1, key: "ABCD2345", title: "Alpha" }]),
        citationLookup: { status: "fresh" },
        libraryScope: { current: [] },
        profile: profileReader(),
      },
      {
        logs: captured.logs,
        openPopover: (parent, targetEl) =>
          new FakePopover(parent, targetEl, failure) as FakePopover &
            CitationHoverPopover,
      },
    );

    await expect(
      run.runtime.runPromise(
        run.service.showWork(
          workRequest({ kind: "item", indexedKey: "ABCD2345" }),
        ),
      ),
    ).rejects.toThrow("draw failed");
    expect(captured.errors).toEqual([
      {
        message: "Cannot show the entries of a hovered citation",
        category: ["citation-popover"],
        annotations: { error: failure },
      },
    ]);
  });

  it("refreshes a citekey from pending through missing, unique, and ambiguous", async () => {
    const events = testEvents<Record<string, () => void>>(["changed"]);
    const popovers: FakePopover[] = [];
    const item = {
      itemID: 1,
      libraryID: 1,
      key: "ABCD2345",
      indexedKey: "ABCD2345",
    };
    let resolution = { kind: "missing" as const } as
      | { kind: "missing" }
      | { kind: "unique"; item: typeof item }
      | {
          kind: "ambiguous";
          candidates: readonly [typeof item, typeof item];
        };
    const lookup = {
      status: "pending" as "pending" | "fresh" | "failed",
      read: vi.fn(async () => lookupAnswer({ doe2024: resolution })),
      changed: events.streams.changed,
    };
    await using run = citationPopoverFixture(
      {
        host: {},
        db: reads([
          {
            itemID: 1,
            key: "ABCD2345",
            citationKey: "doe2024",
            title: "Unique study",
          },
        ]),
        citationLookup: lookup,
        libraryScope: { current: [] },
        profile: profileReader(),
      },
      {
        openPopover: (parent, targetEl) => {
          const popover = new FakePopover(parent, targetEl);
          popovers.push(popover);
          return popover as FakePopover & CitationHoverPopover;
        },
      },
    );
    const request = workRequest({ kind: "citekey", citekey: "doe2024" });

    await run.runtime.runPromise(run.service.showWork(request));
    expect(contentProps(popovers[0]!.draws.at(-1))).toMatchObject({
      pending: true,
      blocks: [{ kind: "unresolved" }],
    });

    lookup.status = "fresh";
    events.emit("changed");
    await vi.waitFor(() =>
      expect(contentProps(popovers[0]!.draws.at(-1))).toMatchObject({
        pending: false,
        blocks: [{ kind: "unresolved" }],
      }),
    );

    resolution = { kind: "unique", item };
    events.emit("changed");
    await vi.waitFor(() =>
      expect(contentProps(popovers[0]!.draws.at(-1)).blocks).toMatchObject([
        { kind: "entry", summary: "Unique study" },
      ]),
    );

    const beforeFailure = popovers[0]!.draws.length;
    lookup.status = "failed";
    events.emit("changed");
    await vi.waitFor(() =>
      expect(popovers[0]!.draws.length).toBeGreaterThan(beforeFailure),
    );
    expect(contentProps(popovers[0]!.draws.at(-1)).blocks).toMatchObject([
      { kind: "entry", summary: "Unique study" },
    ]);

    resolution = {
      kind: "ambiguous",
      candidates: [
        item,
        { ...item, itemID: 2, key: "EFGH2345", indexedKey: "EFGH2345" },
      ],
    };
    lookup.status = "fresh";
    events.emit("changed");
    await vi.waitFor(() =>
      expect(contentProps(popovers[0]!.draws.at(-1)).blocks).toMatchObject([
        { kind: "ambiguous", citekey: "doe2024" },
      ]),
    );
  });

  it("keeps the newer work when the pointer moves before the first read settles", async () => {
    const captured = captureWarnings();
    const popovers: FakePopover[] = [];
    const pending = Promise.withResolvers<BibliographyRenderResult | null>();
    const readBibliography = vi
      .fn<() => Promise<BibliographyRenderResult | null>>()
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValue(null);
    const db = reads([
      { itemID: 1, key: "ABCD2345", title: "First work" },
      { itemID: 2, key: "EFGH2345", title: "Second work" },
    ]);
    await using run = citationPopoverFixture(
      {
        host: {},
        db,
        citationLookup: { status: "fresh" },
        libraryScope: { current: [] },
        profile: profileReader(),
        bibliographyRender: { readBibliography },
      },
      {
        logs: captured.logs,
        openPopover: (parent, targetEl) => {
          const popover = new FakePopover(parent, targetEl);
          popovers.push(popover);
          return popover as FakePopover & CitationHoverPopover;
        },
      },
    );
    const parent: HoverParent = { hoverPopover: null };
    const win = {} as Window;
    const firstRequest = {
      ...workRequest({ kind: "item", indexedKey: "ABCD2345" }),
      hoverParent: parent,
      targetEl: target(win),
    };
    const first = run.runtime.runPromise(run.service.showWork(firstRequest));
    await vi.waitFor(() => expect(readBibliography).toHaveBeenCalledOnce());
    const secondRequest = {
      ...workRequest({ kind: "item", indexedKey: "EFGH2345" }),
      hoverParent: parent,
      targetEl: target(win),
    };

    await run.runtime.runPromise(run.service.showWork(secondRequest));
    const presentations = popovers[0]!.draws.flatMap((draw) => {
      const content = findContentProps(draw);
      return content ? [content] : [];
    });
    expect(presentations.at(-1)?.blocks).toMatchObject([
      { kind: "entry", summary: "Second work" },
    ]);

    pending.reject(new DOMException("Aborted", "AbortError"));
    await first;
    await expect(pending.promise).rejects.toThrow("Aborted");
    expect(
      popovers[0]!.draws.flatMap((draw) =>
        findContentProps(draw) ? [draw] : [],
      ),
    ).toHaveLength(1);
    expect(captured.warnings).toEqual([]);
  });

  it("keeps the corrected presentation when an older render settles later", async () => {
    const events = testEvents<Record<string, () => void>>(["invalidated"]);
    const popovers: FakePopover[] = [];
    const pending = Promise.withResolvers<BibliographyRenderResult | null>();
    const readBibliography = vi
      .fn<() => Promise<BibliographyRenderResult | null>>()
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValue(null);
    const db = reads([{ itemID: 1, key: "ABCD2345", title: "Old title" }]);
    await using run = citationPopoverFixture(
      {
        host: {},
        db,
        citationLookup: { status: "fresh" },
        libraryScope: { current: [] },
        profile: profileReader(),
        bibliographyRender: {
          readBibliography,
          invalidated: events.streams.invalidated,
        },
      },
      {
        openPopover: (parent, targetEl) => {
          const popover = new FakePopover(parent, targetEl);
          popovers.push(popover);
          return popover as FakePopover & CitationHoverPopover;
        },
      },
    );
    const request = workRequest({ kind: "item", indexedKey: "ABCD2345" });
    const first = run.runtime.runPromise(run.service.showWork(request));
    await vi.waitFor(() => expect(readBibliography).toHaveBeenCalledOnce());

    db.holds([{ itemID: 1, key: "ABCD2345", title: "Corrected title" }]);
    events.emit("invalidated");
    await vi.waitFor(() => expect(popovers[0]?.draws).toHaveLength(1));
    const corrected = await run.readWork(request);
    expect(corrected.blocks).toMatchObject([
      { kind: "entry", summary: "Corrected title" },
    ]);

    pending.resolve(null);
    await Promise.all([pending.promise, first]);

    expect(popovers[0]?.draws).toHaveLength(1);
  });

  it("keeps the displayed exact identity and blocks an action after deletion", async () => {
    const popovers: FakePopover[] = [];
    const db = reads([{ itemID: 1, key: "ABCD2345", title: "Exact Item" }]);
    const open = vi.fn();
    await using run = citationPopoverFixture(
      {
        host: {},
        db,
        citationLookup: { status: "fresh" },
        libraryScope: { current: [] },
        profile: profileReader(),
      },
      {
        openPopover: (parent, targetEl) => {
          const popover = new FakePopover(parent, targetEl);
          popovers.push(popover);
          return popover as FakePopover & CitationHoverPopover;
        },
      },
    );
    const request = {
      ...workRequest({ kind: "item", indexedKey: "ABCD2345" }),
      open,
    };

    await run.runtime.runPromise(run.service.showWork(request));
    const shown = contentProps(popovers[0]!.draws.at(-1));
    const block = shown.blocks[0];
    if (!block || block.kind !== "entry")
      throw new Error("the Item has no entry");
    shown.actions.onOpenNote(block, {} as ReactMouseEvent<HTMLElement>);
    shown.actions.onDone();
    await vi.waitFor(() =>
      expect(open).toHaveBeenCalledExactlyOnceWith("ABCD2345", false),
    );

    open.mockClear();
    await run.runtime.runPromise(run.service.showWork(request));
    const again = contentProps(popovers.at(-1)!.draws.at(-1));
    const current = again.blocks[0];
    if (!current || current.kind !== "entry") {
      throw new Error("the Item has no current entry");
    }
    db.holds([]);
    again.actions.onOpenNote(current, {} as ReactMouseEvent<HTMLElement>);
    again.actions.onDone();
    await vi.waitFor(() =>
      expect(contentProps(popovers.at(-1)!.draws.at(-1)).unavailable).toBe(
        "item",
      ),
    );
    expect(open).not.toHaveBeenCalled();
  });

  it("keeps the exact Item identity while a database failure recovers", async () => {
    const events = testEvents<Record<string, () => void>>(["invalidated"]);
    const popovers: FakePopover[] = [];
    const db = reads([{ itemID: 1, key: "ABCD2345", title: "Before lock" }]);
    await (await db.acquireRead())[Symbol.asyncDispose]();
    db.lock();
    const lookup = vi.fn();
    await using run = citationPopoverFixture(
      {
        host: {},
        db,
        citationLookup: { status: "fresh", read: lookup },
        libraryScope: { current: [] },
        profile: profileReader(),
        bibliographyRender: { invalidated: events.streams.invalidated },
      },
      {
        openPopover: (parent, targetEl) => {
          const popover = new FakePopover(parent, targetEl);
          popovers.push(popover);
          return popover as FakePopover & CitationHoverPopover;
        },
      },
    );
    const request = workRequest({ kind: "item", indexedKey: "ABCD2345" });

    await run.runtime.runPromise(run.service.showWork(request));
    expect(contentProps(popovers[0]!.draws.at(-1)).unavailable).toBe(
      "database",
    );

    db.unlock();
    db.holds([{ itemID: 1, key: "ABCD2345", title: "Recovered Item" }]);
    events.emit("invalidated");
    await vi.waitFor(() =>
      expect(contentProps(popovers[0]!.draws.at(-1)).blocks).toMatchObject([
        { kind: "entry", summary: "Recovered Item" },
      ]),
    );
    expect(lookup).not.toHaveBeenCalled();
  });

  it("keeps the lead while content refreshes in place", async () => {
    const popovers: FakePopover[] = [];
    await using run = citationPopoverFixture(
      {
        host: {},
        db: reads(),
        citationLookup: { status: "fresh" },
        libraryScope: { current: [] },
        profile: profileReader(),
      },
      {
        openPopover: (parent, targetEl) => {
          const popover = new FakePopover(parent, targetEl);
          popovers.push(popover);
          return popover as FakePopover & CitationHoverPopover;
        },
      },
    );
    let redraw: ((content: ReactNode) => boolean) | undefined;
    const request: WorkHoverRequest = {
      ...workRequest({ kind: "item", indexedKey: "GONE0001" }),
      lead: (part) => {
        redraw = part.draw;
        part.draw("The annotation");
      },
    };

    await run.runtime.runPromise(run.service.showWork(request));
    const shown = popovers[0]!.draws.at(-1) as ReactElement<{
      children: readonly ReactNode[];
    }>;
    expect(shown.props.children[0]).toBe("The annotation");
    expect(contentProps(shown).unavailable).toBe("item");

    redraw?.("The edited annotation");
    const edited = popovers[0]!.draws.at(-1) as ReactElement<{
      children: readonly ReactNode[];
    }>;
    expect(edited.props.children[0]).toBe("The edited annotation");
    expect(contentProps(edited).unavailable).toBe("item");
  });

  it("closes a document visit when its source is deleted", async () => {
    await using harness = await createCitationIndexHarness(
      { "draft.md": "[@doe2024]" },
      { zoteroRows: annotationRows },
    );
    const popovers: FakePopover[] = [];
    await using run = citationPopoverFixture(
      {
        host: harness.host,
        db: harness.db,
        services: {
          citationIndex: harness.index,
          citationLookup: harness.lookup,
        },
        libraryScope: harness.libraryScope,
        citationText: { read: () => Promise.resolve(null) },
        profile: profileReader(),
        bibliographyRender: {
          vaultPresentation: { styleId: null, locale: null },
          render: () => Promise.resolve({ kind: "unavailable" }),
        },
      },
      {
        openPopover: (parent, targetEl) => {
          const popover = new FakePopover(parent, targetEl);
          popovers.push(popover);
          return popover as FakePopover & CitationHoverPopover;
        },
      },
    );
    const parent: HoverParent = { hoverPopover: null };

    await run.runtime.runPromise(
      run.service.show({
        event: {} as MouseEvent,
        hoverParent: parent,
        sourcePath: harness.draft.path,
        targetEl: target(),
        works: [{ citekey: "doe2024", indexedKey: "ABCD2345" }],
        shown: undefined,
        open: () => {},
      }),
    );
    expect(popovers[0]?.hidden).toBe(false);

    harness.metadataCache.delete(harness.draft);

    await vi.waitFor(() => expect(popovers[0]?.hidden).toBe(true));
    expect(parent.hoverPopover).toBeNull();
  });

  it("reuses the real visit coordinator and disposes it with the service", async () => {
    const popovers: FakePopover[] = [];
    const run = sourceLessFixture({
      works: [{ itemID: 1, key: "ABCD2345", title: "Alpha" }],
      openPopover: (parent, targetEl) => {
        const popover = new FakePopover(parent, targetEl);
        popovers.push(popover);
        return popover as FakePopover & CitationHoverPopover;
      },
    }).fixture;
    const parent: HoverParent = { hoverPopover: null };
    const win = {} as Window;
    const first = {
      ...workRequest({ kind: "item", indexedKey: "ABCD2345" }),
      hoverParent: parent,
      targetEl: target(win),
    };
    const second = { ...first, targetEl: target(win) };

    await run.runtime.runPromise(run.service.showWork(first));
    await run.runtime.runPromise(run.service.showWork(second));

    expect(popovers).toHaveLength(1);
    expect(popovers[0]?.targetEl).toBe(second.targetEl);
    await run[Symbol.asyncDispose]();
    expect(popovers[0]?.hidden).toBe(true);
  });
});
