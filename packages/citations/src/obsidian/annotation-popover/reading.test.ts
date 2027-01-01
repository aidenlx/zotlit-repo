// @vitest-environment happy-dom
import type { DocumentCitations } from "#obsidian/citation-text/present.ts";
import { it } from "@effect/vitest";
import { Option } from "effect";
import type {
  MarkdownPostProcessor,
  MarkdownPostProcessorContext,
  MarkdownRenderChild,
  MarkdownSectionInformation,
  WorkspaceLeaf,
} from "obsidian";
import { Component, MarkdownView } from "obsidian";
import { describe, expect } from "vitest";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { queryClientsFixture } from "@zotlit/plugin-services/core/query-client/__fixtures__.ts";
import { lookupAnswer } from "@zotlit/zotero-reads/__fixtures__/citation-lookup.ts";

import type { AnnotationLinkReadingDeps } from "./reading.ts";
import { AnnotationLinkReadingCore } from "./reading.ts";
import type { AnnotationHoverRequest } from "./service.ts";

import { presented, rendered } from "#__fixtures__/citation-text.ts";
import { recordInlineRenders } from "#__fixtures__/citation-text/rendering.ts";

const HREF = "zotero://open/library/items/RGRPDF24?annotation=PUPR5FG5&page=1";

async function harness(
  stack: AsyncDisposableStack,
  {
    html = `<p><a class="external-link" href="${HREF}"><strong>p. 1</strong></a></p>`,
    citations = () => null,
    held = (path) => {
      const value = citations(path);
      return value === null ? null : { value, status: "fresh" };
    },
    show,
    section: initialSection = null,
  }: {
    html?: string;
    citations?: (path: string) => DocumentCitations | null;
    held?: AnnotationLinkReadingDeps["citations"];
    show?: (request: AnnotationHoverRequest) => void;
    section?: MarkdownSectionInformation | null;
  } = {},
) {
  const renders = stack.use(recordInlineRenders());
  const hovers: AnnotationHoverRequest[] = [];
  let sectionInfo = initialSection;
  let process: MarkdownPostProcessor | undefined;
  const container = document.body.appendChild(document.createElement("div"));
  stack.defer(() => container.remove());
  const view: MarkdownView = Object.assign(
    new MarkdownView(stubService<WorkspaceLeaf>("WorkspaceLeaf", {})),
    {
      containerEl: container,
      hoverPopover: null,
    },
  );
  const service = stack.use(
    new AnnotationLinkReadingCore({
      markdownViews: () => [view],
      host: {
        registerMarkdownPostProcessor: (
          postProcessor: MarkdownPostProcessor,
        ) => {
          process = postProcessor;
          return postProcessor;
        },
      },
      show: Option.some(show ?? ((request) => hovers.push(request))),
      citations: held,
      openItem: () => {
        throw new Error("Nothing opens a Literature Note here");
      },
    }),
  );
  const el = container.appendChild(document.createElement("div"));
  el.innerHTML = html;
  const section = new Component();
  section.load();
  stack.defer(() => section.unload());
  await process!(
    el,
    stubService<MarkdownPostProcessorContext>("MarkdownPostProcessorContext", {
      sourcePath: "drafts/chapter.md",
      addChild: (child: MarkdownRenderChild) => section.addChild(child),
      getSectionInfo: () => sectionInfo,
    }),
  );
  const anchor = el.querySelector("a")!;
  return {
    renders,
    anchor,
    el,
    service,
    section,
    moveSection: (next: MarkdownSectionInformation | null) => {
      sectionInfo = next;
    },
    opened: () => hovers.length > 0,
  };
}

const enter = (anchor: Element, from: Element | null = null): void => {
  anchor.dispatchEvent(
    new MouseEvent("mouseover", { bubbles: true, relatedTarget: from }),
  );
};

const CITATION = `[](${HREF})`;

function citationsOf(starts: readonly number[]): DocumentCitations {
  const text = presented("(Rougier 2014, 1)");
  return {
    lookup: lookupAnswer({}, { RUGIER24: "rougierTenSimpleRules2014" }),
    formatted: new Map([
      [
        CITATION,
        starts.map((start) => ({
          ...text,
          text: {
            ...text.text,
            citations: [{ id: "RUGIER24", mode: "normal" as const }],
          },
          start,
        })),
      ],
    ]),
    entrySerials: false,
    summaries: new Map(),
    literalWorks: new Map(),
  };
}

describe("Annotation Citations in reading view", () => {
  it("shows the formatted citation in an empty link, and its hover names the Annotation", async () => {
    await using stack = new AsyncDisposableStack();
    const shown: AnnotationHoverRequest[] = [];
    const run = await harness(stack, {
      html: `<p>See <a class="external-link" href="${HREF}"></a>.</p>`,
      citations: () => citationsOf([4]),
      show: (request) => shown.push(request),
    });

    expect(run.renders.latest(run.anchor)).toEqual(
      rendered("(Rougier 2014, 1)").content,
    );

    enter(run.anchor);
    expect(shown[0]?.link.annotationKey).toBe("PUPR5FG5");
  });

  it("keeps a link with text", async () => {
    await using stack = new AsyncDisposableStack();
    const shown: AnnotationHoverRequest[] = [];
    const run = await harness(stack, {
      citations: () => citationsOf([4]),
      show: (request) => shown.push(request),
    });

    expect(run.anchor.querySelector("strong")).not.toBeNull();
    expect(run.renders.count).toBe(0);
  });

  it("matches each link to the citation its section holds", async () => {
    await using stack = new AsyncDisposableStack();
    const second = "(Rougier 2014, 1) again";
    const run = await harness(stack, {
      html: `<p><a class="external-link" href="${HREF}"></a></p>`,
      section: { text: `${CITATION}\n${CITATION}`, lineStart: 1, lineEnd: 1 },
      citations: () => {
        const citations = citationsOf([0, CITATION.length + 1]);
        const [first, later] = citations.formatted.get(CITATION)!;
        (citations.formatted as Map<string, unknown>).set(CITATION, [
          first,
          {
            ...later!,
            text: { ...later!.text, content: [{ t: "Str", c: second }] },
          },
        ]);
        return citations;
      },
    });

    expect(run.renders.latest(run.anchor)).toEqual(rendered(second).content);
  });

  it("rewrites the citation in place when its note's citations change", async () => {
    await using stack = new AsyncDisposableStack();
    let citations: DocumentCitations | null = null;
    const run = await harness(stack, {
      html: `<p><a class="external-link" href="${HREF}"></a></p>`,
      citations: () => citations,
    });
    expect(run.anchor.hasChildNodes()).toBe(false);

    citations = citationsOf([0]);
    run.service.refresh("drafts/chapter.md");

    expect(run.renders.latest(run.anchor)).toEqual(
      rendered("(Rougier 2014, 1)").content,
    );
  });

  it("restores the native annotation link when formatting disappears", async () => {
    await using stack = new AsyncDisposableStack();
    let citations: DocumentCitations | null = null;
    const run = await harness(stack, {
      html: `<p><a class="external-link" href="${HREF}"></a></p>`,
      citations: () => citations,
    });
    const native = run.anchor.cloneNode(true);
    citations = citationsOf([0]);
    run.service.refresh("drafts/chapter.md");
    expect(run.renders.latest(run.anchor)).toEqual(
      rendered("(Rougier 2014, 1)").content,
    );

    citations = { ...citations, formatted: new Map() };
    run.service.refresh("drafts/chapter.md");

    expect.soft(run.anchor.hasChildNodes()).toBe(false);
    expect.soft(run.anchor.isEqualNode(native)).toBe(true);
    expect(run.el.querySelector("a")).toBe(run.anchor);
    expect(run.anchor.getAttribute("href")).toBe(HREF);
    enter(run.anchor);
    expect(run.opened()).toBe(true);

    citations = citationsOf([0]);
    run.service.refresh("drafts/chapter.md");
    expect(run.renders.latest(run.anchor)).toEqual(
      rendered("(Rougier 2014, 1)").content,
    );
  });

  it("keeps the formatted annotation citation while a read is pending after an edit above it", async () => {
    await using stack = new AsyncDisposableStack();
    const queries = stack.use(queryClientsFixture());
    const path = "drafts/chapter.md";
    const key = ["citations", path];
    const initial = citationsOf([0]);
    await queries.bridge.runPromise(queries.ask(key, async () => initial));
    const run = await harness(stack, {
      html: `<p><a class="external-link" href="${HREF}"></a></p>`,
      held: (sourcePath) =>
        queries.bridge.runSync(
          queries.peek<DocumentCitations>(["citations", sourcePath]),
        ),
      section: { text: CITATION, lineStart: 0, lineEnd: 0 },
    });
    expect(run.renders.latest(run.anchor)).toEqual(
      rendered("(Rougier 2014, 1)").content,
    );

    queries.bridge.runSync(queries.invalidate(key));
    const gate = Promise.withResolvers<DocumentCitations>();
    const reading = queries.bridge.runPromise(
      queries.ask(key, () => gate.promise),
    );
    try {
      run.moveSection({
        text: `Added line\n${CITATION}`,
        lineStart: 1,
        lineEnd: 1,
      });
      run.service.refresh(path);
      expect(run.anchor.hasChildNodes()).toBe(true);
      expect(run.renders.latest(run.anchor)).toEqual(
        rendered("(Rougier 2014, 1)").content,
      );
    } finally {
      gate.resolve(citationsOf(["Added line\n".length]));
      await reading;
    }
    run.service.refresh(path);
    expect(run.anchor.hasChildNodes()).toBe(true);
    expect(run.renders.latest(run.anchor)).toEqual(
      rendered("(Rougier 2014, 1)").content,
    );
  });
});
