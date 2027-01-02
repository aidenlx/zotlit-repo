import { FeatureTest } from "@zotlit/pdfjs/lib";

import type { PdfReader } from "#/core/index.ts";

import {
  addStyle,
  fixtureSource,
  installStyles,
  mountFixture,
  part,
  testEngine,
  within,
} from "#test/reader.ts";

interface Gesture {
  readonly scaleFactor: number;
  /** One letter for each touchstart and touchmove, a capital where the reader prevented it. */
  readonly events: string;
}

export interface ZoomReport {
  readonly pinches: Readonly<
    Record<
      "onThePage" | "besideAThumb" | "fromTheBar" | "fromAButton",
      Gesture
    >
  >;
  readonly scrolls: Readonly<
    Record<
      "thumbRests" | "thumbSlipsLater" | "besideTheReader",
      Gesture
    >
  >;
  readonly thumbFirst: readonly { distance: number; scaleFactor: number }[];
  readonly thumbRestsOnIos: Gesture;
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

export async function run(): Promise<ZoomReport> {
  installStyles();
  using engine = testEngine();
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
  const thumbRests = () =>
    gesture(reader, (fingers) => {
      fingers.down(onThePage);
      fingers.down(onTheBar);
      fingers.moveBy(120, 2);
    });
  const thumbFirst = [];
  for (const drift of [0, 40]) {
    let start = 0;
    const { scaleFactor } = await gesture(reader, (fingers) => {
      fingers.down(onTheBar);
      if (drift > 0) fingers.moveBy(drift);
      start = reader.container.scrollTop;
      fingers.down(onThePage);
      fingers.moveBy(0, -60);
      fingers.moveBy(20, -60);
    });
    thumbFirst.push({ distance: reader.container.scrollTop - start, scaleFactor });
  }
  const scrolls = {
    thumbRests: await thumbRests(),
    thumbSlipsLater: await gesture(reader, (fingers) => {
      fingers.down(onThePage);
      fingers.down(onTheBar);
      fingers.moveBy(60, 0);
      fingers.moveBy(60, 20);
    }),
    besideTheReader: await gesture(reader, (fingers) => {
      fingers.down([bar.right + 50, bar.top]);
      fingers.down(onThePage);
      fingers.moveBy(-60, 60);
    }),
  };
  FeatureTest.setPlatform({ ...FeatureTest.platform, isChromium: false });
  const thumbRestsOnIos = await thumbRests();
  return { pinches, scrolls, thumbFirst, thumbRestsOnIos, pressAfterAPinch };
}
