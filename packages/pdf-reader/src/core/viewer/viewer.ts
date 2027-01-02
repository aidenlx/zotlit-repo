import type { PageSpan } from "#/core/find/hits.ts";
import type { FindOffset, PageText } from "#/core/find/page-text.ts";
import type { ReaderHost } from "#/core/host.ts";
import type { PageTheme } from "#/core/theme/theme.ts";
import type { PageViewport, PDFDocumentProxy, PDFPageProxy } from "#/pdfjs.ts";

import type { PageOfItems } from "@zotlit/pdf-structure";
import { foldChinese, pageEndsInBlocks } from "@zotlit/pdf-structure";
import { AnnotationEditorType } from "@zotlit/pdfjs/lib";
import {
  EventBus,
  LinkTarget,
  PDFFindController,
  PDFLinkService,
  PDFViewer,
  RenderingStates,
  SpreadMode,
} from "@zotlit/pdfjs/viewer";

import { pageTextOf } from "#/core/find/page-text.ts";

export interface PageView {
  readonly id: number;
  readonly div: HTMLDivElement;
  readonly viewport: PageViewport;
  readonly width: number;
  readonly height: number;
  readonly scale: number;
  readonly rotation: number;
  readonly textLayer: { readonly div: HTMLDivElement } | null;
  readonly renderingState: number;
  readonly pdfPage: PDFPageProxy | null;
  readonly renderingId: string;
  readonly _textHighlighter: {
    readonly textDivs?: readonly HTMLElement[];
    readonly textContentItemsStr?: readonly string[] | null;
  };
  pageBackground: string | null;
  pageInvert: boolean;
  setPdfPage(page: PDFPageProxy): void;
  update(change: { readonly scale?: number }): void;
  reset(): void;
}

export interface PageEvent {
  readonly source: unknown;
  readonly pageNumber: number;
  readonly cssTransform?: boolean;
  readonly isDetailView?: boolean;
  readonly error?: unknown;
}

export interface ScaleEvent {
  readonly scale: number;
  readonly presetValue?: string;
}

export type Destination = readonly unknown[];

export interface FindMatches {
  readonly matches: readonly (readonly [start: FindOffset, length: number])[];
  readonly onNextPage: readonly {
    readonly matchIndex: number;
    readonly span: PageSpan;
  }[];
}

export interface ReaderViewer extends Disposable {
  readonly pdfViewer: PDFViewer;
  readonly eventBus: EventBus;
  readonly linkService: PDFLinkService;
  readonly signal: AbortSignal;
  on<E>(event: string, listener: (event: E) => void): void;
  open(proxy: PDFDocumentProxy | null): void;
  pageView(pageIndex: number): PageView | null;
  loadPage(view: PageView): void;
  pageCount(): number;
  visiblePages(): readonly PageView[];
  refreshLocation(): void;
  renderView(view: PageView): void;
  findMatches(pageIndex: number): FindMatches;
  selectMatch(
    match: { readonly pageIndex: number; readonly matchIndex: number },
    options: { readonly scroll: boolean },
  ): void;
  pageText(pageIndex: number): PageText | undefined;
  paint(theme: PageTheme): void;
}

const MAX_CANVAS_PIXELS = 16_777_216;
const EXTERNAL_LINK_REL = "noopener noreferrer nofollow";

export const IMAGE_RESOURCES = "data:,";

function readerL10n(t: ReaderHost["t"]) {
  const label = (element: Element) => {
    if (element.getAttribute("data-l10n-id") !== "pdfjs-page-landmark") return;
    const args = JSON.parse(element.getAttribute("data-l10n-args") ?? "{}") as {
      readonly page?: number;
    };
    element.setAttribute(
      "aria-label",
      t("pdf_reader_page", { page: args.page ?? "" }),
    );
  };
  return {
    getLanguage: () => "en",
    getDirection: () => "ltr",
    get: async (_ids: string) => "",
    translate: async (element: Element) => {
      label(element);
      for (const child of element.querySelectorAll("[data-l10n-id]")) {
        label(child);
      }
    },
    translateOnce: async (_element: Element) => {},
    destroy: async () => {},
    pause: () => {},
    resume: () => {},
  };
}

export function isFinished(view: PageView): boolean {
  return view.renderingState === RenderingStates.FINISHED;
}

export function isPainted(view: PageView): boolean {
  const text = view.textLayer?.div;
  return (
    isFinished(view) && text?.parentNode === view.div && text.hidden === false
  );
}

export function hasStarted(view: PageView): boolean {
  return view.renderingState !== RenderingStates.INITIAL;
}

interface VisiblePage {
  readonly id: number;
  readonly view: PageView;
  readonly visibleArea: { readonly minY: number; readonly maxY: number } | null;
  percent: number;
}

interface VisiblePages {
  readonly first?: unknown;
  readonly views: VisiblePage[];
}

/** pdf.js turns to the page that shows the largest part of its area, and fits the zoom to that page. A page wider than the pane then loses to a narrower page below it. Pages in one column scroll down, so here only the height counts. */
class ReaderPages extends PDFViewer {
  override _getVisiblePages(): VisiblePages {
    const visible = super._getVisiblePages() as VisiblePages;
    if (this.spreadMode !== SpreadMode.NONE) return visible;
    for (const page of visible.views) {
      const { visibleArea: area, view } = page;
      page.percent = area
        ? ((area.maxY - area.minY) / view.div.clientHeight) * 100
        : 100;
    }
    visible.views.sort((a, b) =>
      a.percent === b.percent ? a.id - b.id : b.percent - a.percent,
    );
    return visible;
  }

  /** pdf.js calls this at each zoom and each page turn. */
  override clearSelection(): void {}
}

type ByPage<T> = readonly (readonly T[])[] | undefined;

interface MatchRest {
  readonly pageIdx: number;
  readonly start: number;
  readonly length: number;
  readonly match: { readonly pageIdx: number; readonly matchIdx: number };
}

export function createViewer(options: {
  readonly container: HTMLDivElement;
  readonly viewer: HTMLDivElement;
  readonly removePageBorders: boolean;
  readonly t: ReaderHost["t"];
}): ReaderViewer {
  const lifetime = new AbortController();
  const eventBus = new EventBus();
  const linkService = new PDFLinkService({
    eventBus,
    externalLinkTarget: LinkTarget.BLANK,
    externalLinkRel: EXTERNAL_LINK_REL,
  });
  let texts: (PageText | undefined)[] = [];
  const findController = new PDFFindController({
    linkService,
    eventBus,
    foldText: foldChinese,
    getPageEnds: (pages: readonly Promise<PageOfItems>[]) => {
      const own: typeof texts = [];
      texts = own;
      for (const [index, page] of pages.entries())
        void page.then((items) => {
          own[index] = pageTextOf(items);
        });
      return pageEndsInBlocks(pages);
    },
  });
  const viewerOptions: ConstructorParameters<typeof PDFViewer>[0] & {
    readonly abortSignal: AbortSignal;
  } = {
    container: options.container,
    viewer: options.viewer,
    eventBus,
    linkService,
    findController,
    imageResourcesPath: IMAGE_RESOURCES,
    l10n: readerL10n(options.t) as NonNullable<PDFViewer["l10n"]>,
    annotationEditorMode: AnnotationEditorType.DISABLE,
    removePageBorders: options.removePageBorders,
    maxCanvasPixels: MAX_CANVAS_PIXELS,
    abortSignal: lifetime.signal,
  };
  const pdfViewer = new ReaderPages(viewerOptions);
  linkService.setViewer(pdfViewer);
  const pageView = (pageIndex: number): PageView | null =>
    (pdfViewer.getPageView(pageIndex) as PageView | undefined) ?? null;
  return {
    pdfViewer,
    eventBus,
    linkService,
    signal: lifetime.signal,
    on: (event, listener) => {
      eventBus.on(event, listener, { signal: lifetime.signal });
    },
    open: (proxy) => {
      pdfViewer.setDocument(proxy);
      linkService.setDocument(proxy);
    },
    pageView,
    loadPage: (view) => {
      pdfViewer.pdfDocument?.getPage(view.id).then(
        (page) => {
          if (!view.pdfPage && pageView(view.id - 1) === view)
            view.setPdfPage(page);
        },
        () => {},
      );
    },
    pageCount: () => pdfViewer.pagesCount,
    visiblePages: () =>
      pdfViewer._getVisiblePages().views.map(({ view }) => view),
    refreshLocation: () => {
      const { first } = pdfViewer._getVisiblePages();
      if (first) pdfViewer._updateLocation(first);
    },
    renderView: (view) => {
      pdfViewer.renderingQueue?.renderView(view as never);
    },
    findMatches: (pageIndex) => {
      const lengths = findController.pageMatchesLength as ByPage<number>;
      const starts = findController.pageMatches as ByPage<number>;
      const rests = findController.pageMatchRests as ByPage<MatchRest>;
      return {
        matches: (starts?.[pageIndex] ?? []).map(
          (start, at) => [start, lengths![pageIndex]![at]!] as const,
        ),
        onNextPage: (rests?.[pageIndex + 1] ?? []).flatMap(
          ({ pageIdx, start, length, match }) =>
            match.pageIdx === pageIndex
              ? [
                  {
                    matchIndex: match.matchIdx,
                    span: { pageIndex: pageIdx, start, length },
                  },
                ]
              : [],
        ),
      };
    },
    selectMatch: ({ pageIndex, matchIndex }, scrolling) =>
      findController.selectMatch(pageIndex, matchIndex, scrolling),
    pageText: (pageIndex) => texts[pageIndex],
    paint: (theme) => {
      pdfViewer.pageBackground = theme.background;
      pdfViewer.pageInvert = theme.invert;
      for (let index = 0; index < pdfViewer.pagesCount; index++) {
        const view = pageView(index)!;
        view.pageBackground = theme.background;
        view.pageInvert = theme.invert;
      }
    },
    [Symbol.dispose]: () => {
      if (lifetime.signal.aborted) return;
      pdfViewer.setDocument(null);
      linkService.setDocument(null);
      lifetime.abort();
    },
  };
}
