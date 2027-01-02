import { FeatureTest } from "@zotlit/pdfjs/lib";

import type { PdfEngine, PdfReader } from "#/core/index.ts";

import { testHost } from "#test/host.ts";
import { bytesSource, columnPaper } from "#test/pdf.ts";
import {
  addStyle,
  effectsRun,
  fixtureSource,
  installStyles,
  mountFixture,
  observeFor,
  part,
  scrollHandled,
  testEngine,
  until,
  within,
} from "#test/reader.ts";

interface Gesture {
  readonly scaleFactor: number;
  /** One letter for each touchstart and touchmove, a capital where the reader prevented it. */
  readonly events: string;
}

export interface ZoomReport {
  readonly columns: Awaited<ReturnType<typeof readColumns>>;
  readonly pinches: Readonly<
    Record<
      "onThePage" | "besideAThumb" | "fromTheBar" | "fromAButton",
      Gesture
    >
  >;
  readonly scrolls: Readonly<
    Record<
      "thumbFirst" | "thumbMovedBefore" | "pageFirst",
      { distance: number; scaleFactor: number }
    >
  >;
  readonly besideTheReader: Gesture;
  readonly thumbRestsOnIos: readonly Gesture[];
  readonly pressAfterAPinch: boolean;
}

type Point = readonly [x: number, y: number];

const STEPS = 20;

const middleOf = (element: Element): Point => {
  const { x, y, width, height } = element.getBoundingClientRect();
  return [x + width / 2, y + height / 2];
};

class Fingers {
  readonly #startedOn: Element[] = [];
  #points: Point[] = [];
  events = "";

  #touch(identifier: number): Touch {
    const [clientX, clientY] = this.#points[identifier]!;
    const target = this.#startedOn[identifier]!;
    const screen = { screenX: clientX, screenY: clientY };
    return new Touch({ identifier, target, clientX, clientY, ...screen });
  }

  #send(
    type: string,
    changed: readonly number[],
    down: Iterable<number> = this.#startedOn.keys(),
  ): boolean {
    let prevented = false;
    const touches = [...down].map((id) => this.#touch(id));
    for (const target of new Set(changed.map((id) => this.#startedOn[id]!))) {
      const changedTouches = changed
        .filter((id) => this.#startedOn[id] === target)
        .map((id) => this.#touch(id));
      const event = new TouchEvent(type, {
        bubbles: true,
        cancelable: true,
        touches,
        changedTouches,
      });
      if (!target.dispatchEvent(event)) prevented = true;
    }
    return prevented;
  }

  #sendPointer(type: string, id: number): void {
    const [clientX, clientY] = this.#points[id]!;
    this.#startedOn[id]!.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerType: "touch",
        pointerId: id + 1,
        clientX,
        clientY,
      }),
    );
  }

  down(at: Point): void {
    this.#startedOn.push(document.elementFromPoint(...at)!);
    const id = this.#points.push(at) - 1;
    this.#sendPointer("pointerdown", id);
    this.events += this.#send("touchstart", [id]) ? "S" : "s";
  }

  moveBy(...distances: readonly number[]): void {
    const from = this.#points;
    const moving = [...from.keys()].filter((id) => distances[id] !== 0);
    for (let step = 1; step <= STEPS; step++) {
      this.#points = from.map(([x, y], id) => [
        x,
        y + (distances[id]! * step) / STEPS,
      ]);
      this.events += this.#send("touchmove", moving) ? "M" : "m";
    }
  }

  up(): void {
    const down = new Set(this.#startedOn.keys());
    for (const id of this.#startedOn.keys()) {
      this.#sendPointer("pointerup", id);
      down.delete(id);
      this.#send("touchend", [id], down);
    }
  }
}

async function gesture(
  reader: PdfReader,
  act: (fingers: Fingers) => void,
): Promise<Gesture> {
  reader.set({ zoom: "page-width" });
  await within("the page width", reader.settled());
  const { scale } = reader.state.get();
  const fingers = new Fingers();
  act(fingers);
  fingers.up();
  await within("the zoom", reader.settled());
  const scaleFactor = reader.state.get().scale / scale;
  return { scaleFactor, events: fingers.events };
}

function pressArrives(container: HTMLElement, at: Point): boolean {
  let arrives = false;
  const listener = () => (arrives = true);
  container.addEventListener("pointerdown", listener);
  const finger = new Fingers();
  finger.down(at);
  container.removeEventListener("pointerdown", listener);
  finger.up();
  return arrives;
}

async function readColumns(engine: PdfEngine) {
  using paper = mountFixture(engine, {
    source: bytesSource("columns.pdf", columnPaper()),
    host: { ...testHost(), platform: { phone: true, touchScreen: true } },
  });
  const { reader, element } = paper;
  addStyle(element, "width: 375px; height: 667px;");
  await within("first page", reader.whenRendered(0));
  reader.set({ zoom: "column" });
  await within("left column", reader.settled());
  const { container } = reader;
  const left = container.scrollLeft;
  const button = part(reader, "next-column");
  button.scrollIntoView({ block: "center" });
  await effectsRun();
  const before = reader.paperInView().bottom;
  const finger = new Fingers();
  finger.down(middleOf(button));
  finger.up();
  await effectsRun();
  const after = reader.paperInView().bottom;

  const touch = new Touch({ identifier: 1, target: container });
  container.dispatchEvent(new TouchEvent("touchstart", { touches: [touch] }));
  const drag = scrollHandled(container);
  container.scrollLeft = left + 200;
  await within("dragging the page", drag);
  container.dispatchEvent(new TouchEvent("touchend"));
  container.dispatchEvent(new Event("scroll"));
  await observeFor(200, "momentum continues past the first 140 ms");
  container.scrollLeft = left + 530;
  const coast = container.scrollLeft;
  await until("alignment after momentum", () => container.scrollLeft !== coast);
  const swiped = reader.position()!.place!.left;

  await reader.navigate({ pageIndex: 2 });
  await within("last page", reader.settled());
  const back = scrollHandled(container);
  container.scrollTo(left, 100);
  await within("returning to the first page", back);
  await observeFor(300, "the vertical scroll settles on the first page");
  const returned = reader.position()!.place!;
  return { before, after, swiped, returned };
}

export async function run(): Promise<ZoomReport> {
  installStyles();
  using engine = testEngine();
  const columns = await readColumns(engine);
  using mounted = mountFixture(engine, {
    source: fixtureSource("pdf-reader/chrome.pdf"),
  });
  const { reader, element } = mounted;
  addStyle(element, "width: 400px;");
  await within("open", reader.whenReady());
  await within("settled", reader.settled());
  const bar = part(reader, "bar").getBoundingClientRect();
  const x = bar.left + bar.width / 2;
  const onTheBar: Point = [x, bar.top + 20];
  const onThePage: Point = [x, bar.top - 220];
  const pinchFrom = ([lowerX, lowerY]: Point) =>
    gesture(reader, (fingers) => {
      fingers.down([lowerX, lowerY - 240]);
      fingers.down([lowerX, lowerY]);
      fingers.moveBy(60, -60);
    });
  const pinches = {
    onThePage: await pinchFrom([x, bar.top - 20]),
    besideAThumb: await gesture(reader, (fingers) => {
      fingers.down(onTheBar);
      fingers.down([x, bar.top - 260]);
      fingers.down([x, bar.top - 20]);
      fingers.moveBy(6, 0, 0);
      fingers.moveBy(0, 60, -60);
    }),
    fromTheBar: await pinchFrom(onTheBar),
    fromAButton: await pinchFrom(middleOf(part(reader, "display"))),
  };
  const pressAfterAPinch = pressArrives(reader.container, onThePage);
  const swipe = async (first: "thumb" | "moving thumb" | "page") => {
    let start = 0;
    const { scaleFactor, events } = await gesture(reader, (fingers) => {
      if (first === "page") fingers.down(onThePage);
      fingers.down(onTheBar);
      if (first === "moving thumb") fingers.moveBy(40);
      if (first !== "page") fingers.down(onThePage);
      start = reader.container.scrollTop;
      for (const slip of [2, 20]) {
        if (first === "page") fingers.moveBy(-60, slip);
        else fingers.moveBy(slip, -60);
      }
    });
    return { distance: reader.container.scrollTop - start, scaleFactor, events };
  };
  const scrolls = {
    thumbFirst: await swipe("thumb"),
    thumbMovedBefore: await swipe("moving thumb"),
    pageFirst: await swipe("page"),
  };
  const besideTheReader = await gesture(reader, (fingers) => {
    fingers.down([bar.right + 50, bar.top]);
    fingers.down(onThePage);
    fingers.moveBy(-60, 60);
  });
  FeatureTest.setPlatform({ ...FeatureTest.platform, isChromium: false });
  const thumbRestsOnIos = [await swipe("page"), await swipe("thumb")];
  return { columns, pinches, scrolls, besideTheReader, thumbRestsOnIos, pressAfterAPinch };
}
