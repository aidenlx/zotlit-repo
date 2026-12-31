import type { AnnotationPopoverContentProps } from "#desktop/annotation-popover/content.tsx";
import type { AnnotationPopoverCoreDeps } from "#desktop/annotation-popover/popover.tsx";
import type {
  CitationPopoverShape,
  WorkHoverRequest,
} from "#obsidian/citation-popover/service.ts";
import type { PopoverPart } from "#obsidian/citation-popover/visits.ts";
import { it } from "@effect/vitest";
import { Effect, Layer, Option, Stream } from "effect";
import type { App } from "obsidian";
import { isValidElement } from "react";
import { describe, expect, vi } from "vitest";

import { setup } from "@zotlit/annotations/__fixtures__/annotation-repository.ts";
import { AnnotationRepository } from "@zotlit/annotations/obsidian/annotation-repository/service.ts";
import type {
  AnnotationRecord,
  AnnotationSource,
} from "@zotlit/annotations/obsidian/annotation-repository/service.ts";
import { ExcerptDisplays } from "@zotlit/annotations/obsidian/excerpt-image/display.ts";
import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { buildRuntime } from "@zotlit/plugin-kernel/effect-layer.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import type { ZoteroPrefSnapshot } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import { cannotFail } from "@zotlit/shared/cannot-fail";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import { AnnotationPopover } from "./service.ts";

import { record, recorded } from "#__fixtures__/change-signal.ts";
import { layerAnnotationPopover } from "#desktop/annotation-popover/layer.tsx";
import { AnnotationPopoverCore } from "#desktop/annotation-popover/popover.tsx";
import { CitationPopover } from "#obsidian/citation-popover/service.ts";

function noExcerpt() {
  return {
    excerptDisplay: {
      open: cannotFail(
        "No hovered Annotation here has an Excerpt Image",
        "open was called",
      ),
    },
    excerptRequest: () =>
      Promise.reject(new Error("No Excerpt Image is asked for")),
    commentRenderer: () => () => () => {},
  } satisfies Partial<AnnotationPopoverCoreDeps>;
}

function openPart(stack: AsyncDisposableStack) {
  const drawn: AnnotationRecord[] = [];
  const recordDrawn = record(drawn);
  return {
    drawn,
    part: {
      owner: stubService<PopoverPart["owner"]>("Component", {}),
      subscriptions: stack.use(new DisposableStack()),
      draw: (content) => {
        if (
          isValidElement<AnnotationPopoverContentProps>(content) &&
          content.props.kind === "annotation"
        )
          recordDrawn(content.props.annotation);
        return true;
      },
    } satisfies PopoverPart,
  };
}

const linkTo = (attachmentKey: string, annotationKey: string) => ({
  sourcePath: "note.md",
  link: { attachmentKey, annotationKey, pageLabel: null, groupID: null },
});

const EDITED =
  "update itemAnnotations set comment = 'Figures are easier now' where itemID = 51";

async function layerHarness(
  stack: AsyncDisposableStack,
  citationPopover: Partial<CitationPopoverShape>,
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
    const targetEl = stubService<HTMLElement>("HTMLElement", {});

    await runtime.runPromise(
      popover.show({
        event: stubService<MouseEvent>("MouseEvent", {}),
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
    const { repository, service, bridge, client } = await setup(stack);
    const popover = stack.use(
      new AnnotationPopoverCore({
        ...noExcerpt(),
        annotations: service,
        read: (key) => bridge.runPromise(service.read(key)),
        bridge,
      }),
    );
    const { part, drawn } = openPart(stack);
    await popover.follow(part, linkTo("RGRPDF24", "HRK7BG32"));
    expect(drawn.at(-1)?.comment).toBe("Making figures is hard :(");

    client.sqlite.exec(EDITED);
    await repository.refresh("RGRPDF24");

    await recorded(drawn, () =>
      expect(drawn.at(-1)?.comment).toBe("Figures are easier now"),
    );
  });

  it("draws nothing for a hover that ended before its read landed", async () => {
    await using stack = new AsyncDisposableStack();
    const { repository, bridge } = await setup(stack);
    const list = await repository.read("RGRPDF24");
    const read = Promise.withResolvers<typeof list>();
    const popover = stack.use(
      new AnnotationPopoverCore({
        ...noExcerpt(),
        annotations: {
          hold: () => Effect.succeed({ [Symbol.dispose]: () => {} }),
          annotationsChanged: Stream.never,
        },
        read: () => read.promise,
        bridge,
      }),
    );
    const { part, drawn } = openPart(stack);

    const followed = popover.follow(part, linkTo("RGRPDF24", "HRK7BG32"));
    part.subscriptions.dispose();
    read.resolve(list);
    await followed;

    expect(drawn).toEqual([]);
  });
});
