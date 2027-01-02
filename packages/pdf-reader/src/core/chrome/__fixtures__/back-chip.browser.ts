import type { PdfReader, PdfEngine } from "#/core/index.ts";

import { testHost } from "#test/host.ts";
import { bytesSource, pagesPdf } from "#test/pdf.ts";
import {
  effectsRun,
  fixtureSource,
  installStyles,
  mountFixture,
  part,
  scrollHandled,
  testEngine,
  until,
  within,
} from "#test/reader.ts";

async function follow(reader: PdfReader) {
  await within("the first page", reader.whenRendered(0));
  const link = ".annotationLayer .linkAnnotation a:not([target])";
  await until("the link", () => !!reader.root.querySelector(link));
  reader.root.querySelector<HTMLElement>(link)!.click();
  await until("the destination", () => reader.state.get().pageIndex === 2);
  await within("the jump", reader.settled());
  await until(
    "Back",
    () => !!reader.root.querySelector('[data-zpr-part="link-back"]'),
  );
  await effectsRun();
  return part(reader, "link-back");
}

async function scroll(reader: PdfReader, by: number) {
  const handled = scrollHandled(reader.container);
  reader.container.scrollBy(0, by);
  await within("scroll", handled);
  await effectsRun();
}

function scrollListeners(target: EventTarget) {
  const listeners = new Set<EventListenerOrEventListenerObject>();
  const add = target.addEventListener.bind(target);
  const remove = target.removeEventListener.bind(target);
  target.addEventListener = (type, listener, options) => {
    if (
      type === "scroll" &&
      listener &&
      !(typeof options === "object" && options.once)
    )
      listeners.add(listener);
    add(type, listener, options);
  };
  target.removeEventListener = (type, listener, options) => {
    if (type === "scroll" && listener) listeners.delete(listener);
    remove(type, listener, options);
  };
  return () => listeners.size;
}

async function printedPage(engine: PdfEngine) {
  const host = testHost();
  const pages = new Set<string | number>();
  using paper = mountFixture(engine, {
    source: fixtureSource("pdf-reader/chrome.pdf"),
    kind: "embed",
    host: {
      ...host,
      t(key, vars) {
        if (key === "pdf_reader_back_to_page") pages.add(vars!.page!);
        return host.t(key, vars);
      },
    },
  });
  const { reader } = paper;
  paper.element.style.height = "300px";
  await within("opening the embed", reader.whenRendered(0));
  await effectsRun();
  const listening = scrollListeners(reader.container);
  const back = await follow(reader);
  const onPage = listening();
  const line = reader.pageAt(2)!.textLayer!.querySelector("span")!;
  const bottom = reader.paperInView().bottom;
  await scroll(reader, line.getBoundingClientRect().bottom - bottom + 5);
  const atEdge = {
    visible: back.checkVisibility({ visibilityProperty: true }),
    gap: bottom - back.getBoundingClientRect().bottom,
    line: bottom - line.getBoundingClientRect().bottom,
  };
  reader.set({ showPageLabels: false });
  await effectsRun();

  await scroll(reader, -reader.container.scrollTop);
  return { pages: [...pages], atEdge, onPage, offPage: listening() };
}

async function zoom(engine: PdfEngine) {
  using second = mountFixture(engine, {
    source: bytesSource(
      "destination.pdf",
      pagesPdf(3, {
        0: "<< /Type /Annot /Subtype /Link /Rect [72 700 180 730] /Dest [7 0 R /XYZ 72 400 null] >>",
      }),
    ),
    place: { pageIndex: 0, left: 0, top: 792, zoom: 0.6 },
  });
  const zoomed = second.reader;
  const button = await follow(zoomed);
  zoomed.set({ zoom: 1.5 });
  await within("zoom", zoomed.settled());
  const page = zoomed.pageAt(2)!;
  const [, y = 0] = page.viewport.convertToViewportPoint(72, 400) as number[];
  await scroll(
    zoomed,
    page.div.getBoundingClientRect().top + y - zoomed.paperInView().top - 100,
  );
  return button.checkVisibility({ visibilityProperty: true });
}

export async function run() {
  installStyles();
  using engine = testEngine();
  return { ...(await printedPage(engine)), afterZoom: await zoom(engine) };
}
