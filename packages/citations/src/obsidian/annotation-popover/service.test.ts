// @vitest-environment happy-dom
import type { AnnotationPopoverContentProps } from "#desktop/annotation-popover/content.tsx";
import type {
  CitationPopoverShape,
  WorkHoverRequest,
} from "#obsidian/citation-popover/service.ts";
import { it } from "@effect/vitest";
import { Effect, Layer, Option, Stream } from "effect";
import type { App, HoverParent } from "obsidian";
import type { ReactNode } from "react";
import { isValidElement } from "react";
import { describe, expect, vi } from "vitest";

import { setup } from "@zotlit/annotations/__fixtures__/annotation-repository.ts";
import { ExcerptDisplayFixture } from "@zotlit/annotations/__fixtures__/excerpt-image/display.ts";
import { NodeExcerptImageFixture as ExcerptImageService } from "@zotlit/annotations/__fixtures__/excerpt-image/node-service.ts";
import { redPng } from "@zotlit/annotations/__fixtures__/excerpt-image/png.ts";
import { AnnotationRepository } from "@zotlit/annotations/obsidian/annotation-repository/service.ts";
import type {
  AnnotationRecord,
  AnnotationSource,
} from "@zotlit/annotations/obsidian/annotation-repository/service.ts";
import { ExcerptDisplays } from "@zotlit/annotations/obsidian/excerpt-image/display.ts";
import { savedExcerptRequestOver } from "@zotlit/annotations/obsidian/excerpt-image/request.ts";
import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { buildRuntime } from "@zotlit/plugin-kernel/effect-layer.ts";
import { queryClientsFixture } from "@zotlit/plugin-services/core/query-client/__fixtures__.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import type { ZoteroPrefSnapshot } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import { cannotFail } from "@zotlit/shared/cannot-fail";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import { DbUnavailable } from "@zotlit/zotero-reads/contract/rpc.ts";

import type { AnnotationHoverRequest } from "./service.ts";
import { AnnotationPopover } from "./service.ts";

import { layerAnnotationPopover } from "#desktop/annotation-popover/layer.tsx";
import { AnnotationPopoverCore } from "#desktop/annotation-popover/popover.tsx";
import { CitationPopover } from "#obsidian/citation-popover/service.ts";
import { HoverVisits } from "#obsidian/citation-popover/visits.ts";

function leadOnlyPopover(): Partial<CitationPopoverShape> {
  const visits = new HoverVisits(() => ({}));
  return {
    showWork: (request) =>
      visits.open(request).pipe(
        Effect.map((visit) => {
          const { popover, subscriptions } = visit!;
          request.lead?.({
            owner: popover,
            subscriptions,
            draw: (content) => popover.render(content),
          });
        }),
      ),
  };
}

function hover(
  core: AnnotationPopoverCore,
  visits: HoverVisits<object>,
  {
    hoverParent,
    targetEl,
    link,
    onDraw,
  }: Pick<AnnotationHoverRequest, "hoverParent" | "targetEl" | "link"> & {
    onDraw?: (content: ReactNode) => void;
  },
): Promise<void> {
  const { popover, subscriptions } = Effect.runSync(
    visits.open({ event: new MouseEvent("mouseover"), hoverParent, targetEl }),
  )!;
  return core.follow(
    {
      owner: popover,
      subscriptions,
      draw: (content) => {
        onDraw?.(content);
        return popover.render(content);
      },
    },
    { sourcePath: "note.md", link },
  );
}

async function shownUnder(parent: HoverParent): Promise<HTMLElement> {
  await vi.waitFor(() => expect(parent.hoverPopover).not.toBeNull());
  return parent.hoverPopover!.hoverEl;
}

async function harness(stack: AsyncDisposableStack) {
  const {
    repository,
    service: annotations,
    bridge,
    client,
  } = await setup(stack);
  const drawn: AnnotationRecord[] = [];
  const renderComment = (el: HTMLElement, html: string) => {
    el.textContent = html;
    return () => {
      el.textContent = "";
    };
  };
  const popover = stack.use(
    new AnnotationPopoverCore({
      annotations,
      read: (key) => bridge.runPromise(annotations.read(key)),
      bridge,
      excerptDisplay: {
        open: cannotFail(
          "No hovered Annotation here has an Excerpt Image",
          "open was called",
        ),
      },
      excerptRequest: () =>
        Promise.reject(new Error("No Excerpt Image is asked for")),
      commentRenderer: () => renderComment,
    }),
  );
  const hoverParent: HoverParent = { hoverPopover: null };
  const visits = new HoverVisits(() => ({}));
  stack.defer(() => visits.hideAll());
  return {
    drawn,
    repository,
    client,
    hoverParent,
    show(
      link: Partial<AnnotationHoverRequest["link"]> & { annotationKey: string },
    ): Promise<void> {
      const targetEl = document.body.appendChild(
        document.createElement("span"),
      );
      stack.defer(() => targetEl.remove());
      return hover(popover, visits, {
        hoverParent,
        targetEl,
        link: {
          attachmentKey: "RGRPDF24",
          pageLabel: null,
          groupID: null,
          ...link,
        },
        onDraw: (content) => {
          if (
            isValidElement<AnnotationPopoverContentProps>(content) &&
            content.props.kind === "annotation"
          )
            drawn.push(content.props.annotation);
        },
      });
    },
    shown: () => shownUnder(hoverParent),
  };
}

const COMMENT = "Making figures is hard :(";
const EDITED =
  "update itemAnnotations set comment = 'Figures are easier now' where itemID = 51";

async function layerHarness(
  stack: AsyncDisposableStack,
  citationPopover: Partial<CitationPopoverShape> = leadOnlyPopover(),
) {
  const annotation: AnnotationRecord = {
    key: "LAYER001",
    parentKey: "PDFLAYER",
    type: "highlight",
    text: "Shown through the layer",
    comment: null,
    color: "#ffd400",
    pageLabel: "1",
    sortIndex: "00000|000000|00000",
    tags: [],
    version: null,
    lock: null,
    position: { kind: "pdf-rects", pageIndex: 0, rects: [] },
  };
  const source: AnnotationSource = {
    kind: "zotero-db",
    database: { userID: 1, localUserKey: "user", serverID: "server" },
    libraryID: 1,
    libraryRevision: 1,
  };
  const repository = stubService<AnnotationRepository["Service"]>(
    "AnnotationRepository",
    {
      read: () => Effect.succeed({ source, annotations: [annotation] }),
      hold: () => Effect.succeed({ [Symbol.dispose]: () => {} }),
      annotationsChanged: Stream.never,
    },
  );
  const reads = stubService<ZoteroReads["Service"]>("ZoteroReads", {
    snapshot: cannotFail("No Excerpt Image is asked for", "snapshot was read"),
  });
  const pref = stubService<ZoteroPref["Service"]>("ZoteroPref", {
    current: Effect.succeed({
      dataDir: "/zotero",
      baseAttachmentPath: null,
    } as ZoteroPrefSnapshot),
  });
  const runtime = buildRuntime(
    layerAnnotationPopover.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(AnnotationRepository, repository),
          Layer.succeed(
            ExcerptDisplays,
            stubService<ExcerptDisplays["Service"]>("ExcerptDisplays", {
              open: cannotFail(
                "No hovered Annotation here has an Excerpt Image",
                "open was called",
              ),
            }),
          ),
          Layer.succeed(ZoteroReads, reads),
          Layer.succeed(ZoteroPref, pref),
          Layer.succeed(ObsidianApp, stubService<App>("App", {})),
          Layer.succeed(
            CitationPopover,
            Option.some(
              stubService<CitationPopoverShape>(
                "CitationPopover",
                citationPopover,
              ),
            ),
          ),
        ),
      ),
    ),
    stack,
  );
  await runtime.context();
  return runtime;
}

const LAYER_LINK = {
  attachmentKey: "PDFLAYER",
  annotationKey: "LAYER001",
  pageLabel: null,
  groupID: null,
};

describe("AnnotationPopover", () => {
  it("asks the Citation Popover for the Annotation's Item, with the Annotation above the reference", async () => {
    await using stack = new AsyncDisposableStack();
    const requests: WorkHoverRequest[] = [];
    const open = vi.fn();
    const runtime = await layerHarness(stack, {
      showWork: (request) =>
        Effect.sync(() => {
          requests.push(request);
        }),
    });
    const popover = Option.getOrThrow(runtime.runSync(AnnotationPopover));
    const targetEl = document.body.appendChild(document.createElement("span"));
    stack.defer(() => targetEl.remove());

    await runtime.runPromise(
      popover.show({
        event: new MouseEvent("mouseover"),
        hoverParent: { hoverPopover: null },
        targetEl,
        sourcePath: "note.md",
        link: { ...LAYER_LINK, groupID: 7 },
        open,
      }),
    );

    expect(requests).toMatchObject([
      {
        targetEl,
        work: { kind: "annotation", annotationKey: "LAYER001g7" },
        open,
      },
    ]);
    expect(requests[0]!.lead).toBeTypeOf("function");
  });

  it("redraws an open popover when the annotation changes", async () => {
    await using stack = new AsyncDisposableStack();
    const run = await harness(stack);
    await run.show({ annotationKey: "HRK7BG32" });
    expect(run.drawn.at(-1)?.comment).toBe(COMMENT);

    run.client.sqlite.exec(EDITED);
    await run.repository.refresh("RGRPDF24");

    await vi.waitFor(() =>
      expect(run.drawn.at(-1)?.comment).toBe("Figures are easier now"),
    );
  });

  it("keeps the newer link when the first hover's read lands after it", async () => {
    await using stack = new AsyncDisposableStack();
    const { repository, bridge } = await setup(stack);
    const lists = {
      EPUBBKS2: await repository.read("EPUBBKS2"),
      RGRPDF24: await repository.read("RGRPDF24"),
    };
    const reads: { key: string; held: PromiseWithResolvers<void> }[] = [];
    const service = stack.use(
      new AnnotationPopoverCore({
        annotations: {
          hold: () => Effect.succeed({ [Symbol.dispose]: () => {} }),
          annotationsChanged: Stream.never,
        },
        read: async (key) => {
          const held = Promise.withResolvers<void>();
          reads.push({ key, held });
          await held.promise;
          return lists[key as keyof typeof lists];
        },
        bridge,
        excerptDisplay: {
          open: cannotFail(
            "No hovered Annotation here has an Excerpt Image",
            "open was called",
          ),
        },
        excerptRequest: () =>
          Promise.reject(new Error("No Excerpt Image is asked for")),
        commentRenderer: () => (el, html) => {
          el.textContent = html;
          return () => {};
        },
      }),
    );
    const hoverParent: HoverParent = { hoverPopover: null };
    const visits = new HoverVisits(() => ({}));
    stack.defer(() => visits.hideAll());
    const show = (link: { attachmentKey: string; annotationKey: string }) => {
      const targetEl = document.body.appendChild(
        document.createElement("span"),
      );
      stack.defer(() => targetEl.remove());
      return hover(service, visits, {
        hoverParent,
        targetEl,
        link: { ...link, pageLabel: null, groupID: null },
      });
    };

    const stale = show({
      attachmentKey: "EPUBBKS2",
      annotationKey: "EPUBMRK2",
    });
    const fresh = show({
      attachmentKey: "RGRPDF24",
      annotationKey: "HRK7BG32",
    });
    expect(reads.map(({ key }) => key)).toEqual(["EPUBBKS2", "RGRPDF24"]);
    reads[1]!.held.resolve();
    await fresh;
    reads[0]!.held.resolve();
    await stale;

    const card = await shownUnder(hoverParent);
    expect(
      card
        .querySelector("[data-annotation-key]")
        ?.getAttribute("data-annotation-key"),
    ).toBe("HRK7BG32");
  });
});

describe("AnnotationPopover with an Excerpt Image", () => {
  const DATA_DIR = "/zotero";

  async function harness(stack: AsyncDisposableStack) {
    const { service: annotations, bridge, db } = await setup(stack);
    const images = stack.use(
      new ExcerptImageService({ read: async () => redPng }),
    );
    const display = stack.use(
      new ExcerptDisplayFixture({
        queries: stack.use(queryClientsFixture()),
        resolve: (request, signal) => images.resolve(request, signal),
        stored: (request) => images.stored(request),
      }),
    );
    const service = stack.use(
      new AnnotationPopoverCore({
        annotations,
        read: (key) => bridge.runPromise(annotations.read(key)),
        bridge,
        excerptDisplay: display.service,
        excerptRequest: savedExcerptRequestOver({
          reads: stubService<ZoteroReads["Service"]>("ZoteroReads", {
            snapshot: Effect.map(
              Effect.acquireDisposable(
                Effect.tryPromise({
                  try: () => db.acquireRead(),
                  catch: (cause) =>
                    DbUnavailable.make({ message: String(cause) }),
                }),
              ),
              (lease) => lease.reads,
            ),
          }),
          pref: stubService<ZoteroPref["Service"]>("ZoteroPref", {
            current: Effect.succeed(
              stubService<
                import("@zotlit/plugin-services/core/zotero-pref/service.ts").ZoteroPrefSnapshot
              >("ZoteroPrefSnapshot", {
                dataDir: DATA_DIR,
                baseAttachmentPath: null,
              }),
            ),
          }),
          bridge,
        }),
        commentRenderer: () => () => () => {},
      }),
    );
    const hoverParent: HoverParent = { hoverPopover: null };
    const targetEl = document.body.appendChild(document.createElement("span"));
    stack.defer(() => targetEl.remove());
    const visits = new HoverVisits(() => ({}));
    stack.defer(() => visits.hideAll());
    await hover(service, visits, {
      hoverParent,
      targetEl,
      link: {
        attachmentKey: "RGRPDF24",
        annotationKey: "FDRFQ7C2",
        pageLabel: null,
        groupID: null,
      },
    });
    const card = await shownUnder(hoverParent);
    const img = await vi.waitFor(() => {
      const found = card.querySelector("img");
      expect(found).not.toBeNull();
      return found!;
    });
    return { card, img };
  }

  it("says the Excerpt Image is unavailable when its bytes fail to decode", async () => {
    await using stack = new AsyncDisposableStack();
    const run = await harness(stack);

    run.img.dispatchEvent(new Event("error"));

    await vi.waitFor(() => {
      expect(run.card.querySelector("img")).toBeNull();
    });
  });
});
