// @vitest-environment happy-dom
import type { GraphLeafMembers } from "#obsidian/graph-citations/install.ts";
import type {
  BibliographyRenderOutcome,
  BibliographyRenderResult,
} from "#obsidian/pandoc/render-cache.ts";
import { Effect } from "effect";
import type { HoverParent, MetadataCache, Workspace } from "obsidian";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MemoryVault } from "@zotlit/obsidian-kit/__fixtures__/obsidian-vault.ts";
import { testEvents } from "@zotlit/plugin-kernel/__fixtures__/event-stream.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { effectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import { lookupAnswer } from "@zotlit/zotero-reads/__fixtures__/citation-lookup.ts";
import {
  inProcessReadsService,
  memoryOpener,
  seedWorksSql,
  withState,
} from "@zotlit/zotero-reads/__fixtures__/in-process.ts";

import type { WorkHoverRequest } from "./service.ts";

import { changeSignal } from "#__fixtures__/change-signal.ts";
import { citationPopoverFixture } from "#__fixtures__/citation-popover.ts";
import { profileReader } from "#__fixtures__/profiles.ts";
import { defaults } from "#__fixtures__/settings.ts";
import {
  citedWorkNodeId,
  NO_ADDITIONS,
} from "#obsidian/graph-citations/adapter.ts";
import { wrapNodeHover } from "#obsidian/graph-citations/hover.ts";

const opened: AsyncDisposable[] = [];
afterEach(async () => {
  for (const reads of opened.splice(0)) await reads[Symbol.asyncDispose]();
});

const WORKS_SQL = seedWorksSql([
  { itemID: 1, key: "ABCD2345", title: "Alpha" },
  { itemID: 2, key: "BCDE3456", title: "Beta" },
]);

function reads() {
  const service = inProcessReadsService(memoryOpener(() => WORKS_SQL).open);
  opened.push(service);
  return withState(service, "ready");
}

function harness() {
  const parent: HoverParent = { hoverPopover: null };
  const targets = document.body.appendChild(document.createElement("div"));
  const first = targets.appendChild(document.createElement("span"));
  const second = targets.appendChild(document.createElement("span"));
  const events = testEvents<Record<string, () => void>>([
    "changed",
    "status-changed",
    "invalidated",
  ]);

  const render = vi.fn<() => Promise<BibliographyRenderOutcome>>(async () => ({
    kind: "unavailable",
    reason: "engine-absent",
  }));
  const readBibliography = vi.fn<
    (
      items: unknown,
      options: { signal: AbortSignal },
    ) => Promise<BibliographyRenderResult | null>
  >(async () => null);
  const progress = changeSignal();
  const open = vi.fn(() => progress.notify());
  const textReads: AbortSignal[] = [];
  const db = reads();
  const popover = citationPopoverFixture({
    host: {
      vault: MemoryVault.with({ getFileByPath: (path: string) => ({ path }) }),
    },
    db,
    citationLookup: {
      read: async ({ citekeys = [] }: { citekeys?: readonly string[] }) =>
        lookupAnswer(
          Object.fromEntries(citekeys.map((key) => [key, { kind: "missing" }])),
        ),
      status: "fresh",
      ...events.streams,
    },
    citationIndex: {
      getDocumentCitationSet: async (
        _file: unknown,
        { include }: { include?: { citekeys?: readonly string[] } },
      ) => ({
        lookup: lookupAnswer(
          Object.fromEntries(
            (include?.citekeys ?? []).map((key) => [key, { kind: "missing" }]),
          ),
        ),
        occurrences: [],
        citations: [],
        errors: [],
      }),
    },
    citationText: {
      read: (_path: string, { signal }: { signal: AbortSignal }) => {
        textReads.push(signal);
        progress.notify();
        return new Promise<never>((_resolve, reject) => {
          signal.addEventListener("abort", () =>
            reject(new Error("aborted", { cause: signal.reason })),
          );
        });
      },
    },
    libraryScope: { current: [] },
    profile: profileReader(),
    bibliographyRender: {
      ...events.streams,
      render,
      readBibliography: (
        ...args: Parameters<typeof readBibliography>
      ): ReturnType<typeof readBibliography> => {
        const read = readBibliography(...args);
        progress.notify();
        return read;
      },
      vaultPresentation: { styleId: null, locale: null },
    },
  });
  const { service, runtime } = popover;
  const bridge = effectBridge(runtime);
  return {
    parent,
    first,
    second,
    targets,
    service,
    bridge,
    render,
    readBibliography,
    open,
    events,
    textReads,
    textReadsStarted: (count: number) =>
      progress.until(() => textReads.length >= count),
    bibliographyReadsStarted: (count: number) =>
      progress.until(() => readBibliography.mock.calls.length >= count),
    opened: () => progress.until(() => open.mock.calls.length > 0),
    aborted: (signal: AbortSignal) =>
      new Promise<void>((resolve) => {
        if (signal.aborted) resolve();
        else signal.addEventListener("abort", () => resolve());
      }),
    async show(
      work: string | WorkHoverRequest["work"],
      targetEl = first,
      owner = parent,
    ) {
      await db.ready;
      await act(async () => {
        await runtime.runPromise(
          service.showWork({
            event: new MouseEvent("mouseover"),
            hoverParent: owner,
            targetEl,
            work:
              typeof work === "string"
                ? { kind: "citekey", citekey: work }
                : work,
            open,
          }),
        );
      });
    },
    showDocument(request: Parameters<typeof service.show>[0]): void {
      bridge.runSync(service.show(request));
    },
    hide(parent: HoverParent, targetEl?: HTMLElement): void {
      bridge.runSync(service.hide(parent, targetEl));
    },
    async close(): Promise<void> {
      await popover[Symbol.asyncDispose]();
    },
    async [Symbol.asyncDispose]() {
      await act(async () => {
        await popover[Symbol.asyncDispose]();
      });
      targets.remove();
    },
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.runAllTimers();
  vi.useRealTimers();
});

describe("Citation Popover visits", () => {
  it("keeps the visible card mounted when the hovered work changes", async () => {
    await using run = harness();
    await run.show("alpha");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    const popover = run.parent.hoverPopover!;
    const card = popover.hoverEl;

    await run.show("beta", run.second);

    expect(run.parent.hoverPopover).toBe(popover);
    expect(popover.targetEl).toBe(run.second);
    expect(popover.hoverEl).toBe(card);
    expect(card.isConnected).toBe(true);
    expect(card.textContent).toBe(
      m.references_citekey_unresolved({ citekey: "beta" }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(run.parent.hoverPopover!.hoverEl).toBe(card);
    expect(document.querySelectorAll("[data-citation-popover]")).toHaveLength(
      1,
    );
  });

  it("keeps the first opening deadline while switching pending targets", async () => {
    await using run = harness();
    await run.show("alpha");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    await run.show("beta", run.second);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    const card = run.parent.hoverPopover!.hoverEl;
    expect(card.textContent).toBe(
      m.references_citekey_unresolved({ citekey: "beta" }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(run.parent.hoverPopover!.hoverEl).toBe(card);
  });

  it("keeps the card open through a pending close and entry into its content", async () => {
    await using run = harness();
    await run.show("alpha");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    const card = run.parent.hoverPopover!.hoverEl;
    run.first.dispatchEvent(new MouseEvent("mouseout"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    await run.show("beta", run.second);
    run.second.dispatchEvent(
      new MouseEvent("mouseout", { relatedTarget: card }),
    );
    card.dispatchEvent(
      new MouseEvent("mouseover", { relatedTarget: run.second }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(card.isConnected).toBe(true);
    card.dispatchEvent(new MouseEvent("mouseout"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(run.parent.hoverPopover).toBeNull();
    expect(card.isConnected).toBe(false);
  });

  it("isolates owners and replaces a visit after its target moves to another window", async () => {
    await using run = harness();
    const other: HoverParent = { hoverPopover: null };
    await run.show("alpha");
    await run.show("beta", run.second, other);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    const firstCard = run.parent.hoverPopover!.hoverEl;
    const otherCard = other.hoverPopover!.hoverEl;
    expect(otherCard).not.toBe(firstCard);

    Object.defineProperty(run.first, "win", { value: {}, configurable: true });
    await run.show("gamma");
    expect(firstCard.isConnected).toBe(false);
    expect(otherCard.isConnected).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(run.parent.hoverPopover!.hoverEl).not.toBe(firstCard);
    expect(run.parent.hoverPopover!.hoverEl.textContent).toBe(
      m.references_citekey_unresolved({ citekey: "gamma" }),
    );
  });

  it("cancels pending cards and subscriptions on service unload", async () => {
    await using run = harness();
    await run.show("alpha");
    await run.close();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(run.parent.hoverPopover).toBeNull();
    expect(document.querySelector("[data-citation-popover]")).toBeNull();
    expect(run.events.subscribers("invalidated")).toBe(0);
    expect(run.events.subscribers("changed")).toBe(0);
  });

  it("releases the previous document's subscriptions when showing a graph work", async () => {
    await using run = harness();
    run.showDocument({
      event: new MouseEvent("mouseover"),
      hoverParent: run.parent,
      targetEl: run.first,
      sourcePath: "Draft.md",
      works: [{ citekey: "alpha" }],
      open: run.open,
    });
    await run.show("beta", run.second);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(run.parent.hoverPopover!.hoverEl.textContent).toBe(
      m.references_citekey_unresolved({ citekey: "beta" }),
    );
    expect(run.events.subscribers("invalidated")).toBe(1);
    await run.show({ kind: "item", indexedKey: "ABCD2345" });
    expect(run.events.subscribers("changed")).toBe(0);
    expect(run.events.subscribers("status-changed")).toBe(0);
  });

  it("keeps the newest work and actions when earlier formatting finishes last", async () => {
    await using run = harness();
    const old = Promise.withResolvers<BibliographyRenderResult | null>();
    const next = Promise.withResolvers<BibliographyRenderResult | null>();
    await run.show({ kind: "item", indexedKey: "ABCD2345" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    const card = run.parent.hoverPopover!.hoverEl;
    expect(card.textContent).toContain("Alpha");

    run.readBibliography.mockReturnValueOnce(old.promise);
    run.events.emit("invalidated");
    await act(() => run.bibliographyReadsStarted(2));
    expect(run.readBibliography).toHaveBeenCalledTimes(2);
    run.readBibliography.mockReturnValueOnce(next.promise);
    const showing = run.show(
      { kind: "item", indexedKey: "BCDE3456" },
      run.second,
    );
    await vi.waitFor(() => expect(card.textContent).not.toContain("Alpha"));
    expect(card.textContent).not.toContain("Alpha");
    expect(card.querySelector('[role="button"]')).toBeNull();
    await act(async () => {
      next.resolve(null);
    });
    await showing;
    await act(() => run.aborted(run.readBibliography.mock.calls[1]![1].signal));
    await act(async () => {
      old.reject(new Error("Stale render failed"));
    });
    expect(run.parent.hoverPopover!.hoverEl).toBe(card);
    expect(card.textContent).toContain("Beta");
    expect(card.textContent).not.toContain("Alpha");
    const openNote = card.querySelector<HTMLElement>(
      '[data-citation-popover-actions] [role="button"]',
    )!;
    await act(() => openNote.click());
    await act(() => run.opened());
    expect(run.open).toHaveBeenCalledWith("BCDE3456", false);
    expect(run.parent.hoverPopover).toBeNull();
  });

  it("interrupts the read in flight when a redraw starts the next read", async () => {
    await using run = harness();
    await act(() =>
      run.showDocument({
        event: new MouseEvent("mouseover"),
        hoverParent: run.parent,
        targetEl: run.first,
        sourcePath: "Draft.md",
        works: [{ citekey: "alpha" }],
        open: run.open,
      }),
    );
    await act(() => run.textReadsStarted(1));
    expect(run.textReads).toHaveLength(1);

    await act(async () => {
      run.events.emit("invalidated");
      await run.textReadsStarted(2);
    });

    expect(run.textReads).toHaveLength(2);
    expect(run.textReads[0]!.aborted).toBe(true);
    expect(run.textReads[1]!.aborted).toBe(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(run.parent.hoverPopover!.hoverEl.textContent).toBe("");
  });

  it("interrupts the read of a work when its popover hides", async () => {
    await using run = harness();
    const signals: AbortSignal[] = [];
    run.readBibliography.mockImplementationOnce(
      (_items, { signal }) =>
        new Promise((_resolve, reject) => {
          signals.push(signal);
          signal.addEventListener("abort", () =>
            reject(new Error("aborted", { cause: signal.reason })),
          );
        }),
    );
    const showing = run.show({ kind: "item", indexedKey: "ABCD2345" });
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    expect(signals[0]!.aborted).toBe(false);

    await act(async () => {
      run.hide(run.parent);
    });
    await showing;

    expect(signals[0]!.aborted).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(run.parent.hoverPopover).toBeNull();
    expect(document.querySelector("[data-citation-popover]")).toBeNull();
  });

  it("interrupts the read of a document citation when its popover hides", async () => {
    await using run = harness();
    await act(() =>
      run.showDocument({
        event: new MouseEvent("mouseover"),
        hoverParent: run.parent,
        targetEl: run.first,
        sourcePath: "Draft.md",
        works: [{ citekey: "alpha" }],
        open: run.open,
      }),
    );
    await act(() => run.textReadsStarted(1));
    expect(run.textReads).toHaveLength(1);

    await act(async () => {
      run.hide(run.parent);
      await run.aborted(run.textReads[0]!);
    });

    expect(run.textReads[0]!.aborted).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(run.parent.hoverPopover).toBeNull();
    expect(document.querySelector("[data-citation-popover]")).toBeNull();
  });

  it.each(["retarget", "hide", "unload"] as const)(
    "releases a pending document-text wait on %s",
    async (action) => {
      await using run = harness();
      await act(() =>
        run.showDocument({
          event: new MouseEvent("mouseover"),
          hoverParent: run.parent,
          targetEl: run.first,
          sourcePath: "Draft.md",
          works: [{ citekey: "alpha" }],
          open: run.open,
        }),
      );
      await act(() => run.textReadsStarted(1));
      expect(run.textReads).toHaveLength(1);
      expect(run.textReads[0]!.aborted).toBe(false);

      await act(async () => {
        if (action === "retarget") await run.show("beta", run.second);
        else if (action === "hide") run.hide(run.parent);
        else await run.close();
      });

      await act(() => run.aborted(run.textReads[0]!));
      expect(run.textReads[0]!.aborted).toBe(true);
    },
  );

  it.each([
    ["close", 0, false],
    ["close", 300, true],
    ["remove", 0, false],
    ["remove", 300, true],
    ["disable", 0, false],
    ["disable", 300, true],
  ] as const)(
    "closes a graph visit on %s after %i ms",
    async (action, wait, shown) => {
      await using run = harness();
      const workId = citedWorkNodeId("alpha");
      const engine = Object.assign(run.parent, {
        options: { "zotlit-citation-popover": true },
      });
      const renderer = {
        containerEl: run.targets,
        nodeLookup: { [workId]: { x: 20, y: 30 } },
        scale: 1,
        panX: 0,
        panY: 0,
        onNodeHover: (_event: MouseEvent, _id: string, _type: string) => {},
        onNodeUnhover: () => {},
        setData: (_data: unknown) => {},
      };
      using installed = wrapNodeHover(
        Object.assign(stubService<GraphLeafMembers>("GraphLeafMembers", {}), {
          engine,
          renderer,
          viewType: "graph",
        }),
        {
          workspace: stubService<Pick<Workspace, "trigger">>("Workspace", {}),
          metadataCache: stubService<Pick<MetadataCache, "getCache">>(
            "MetadataCache",
            {},
          ),
          settings: stubService<Pick<PluginSettings["Service"], "current">>(
            "PluginSettings",
            {
              current: Effect.succeed({
                ...defaults,
                "citation.hover-action": "popover",
              }),
            },
          ),
          citationPopover: run.service,
          bridge: run.bridge,
          open: run.open,
        },
        () => ({
          ...NO_ADDITIONS,
          citedWorkNodes: new Map([[workId, "alpha"]]),
        }),
      );
      await act(() =>
        renderer.onNodeHover(new MouseEvent("mouseover"), workId, "unresolved"),
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(wait);
      });
      const card = engine.hoverPopover?.hoverEl;
      expect(card !== undefined).toBe(shown);

      if (action === "close") installed[Symbol.dispose]();
      else {
        if (action === "disable")
          engine.options["zotlit-citation-popover"] = false;
        renderer.setData({
          nodes:
            action === "remove" ? {} : { [workId]: { type: "unresolved" } },
          links: {},
        });
      }

      expect(card?.isConnected ?? false).toBe(false);
      expect(engine.hoverPopover).toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(document.querySelector("[data-citation-popover]")).toBeNull();
    },
  );
});
