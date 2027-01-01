import type { PdfReader } from "#/core/index.ts";

import {
  addStyle,
  fixtureSource,
  frame,
  installStyles,
  mountFixture,
  part,
  testEngine,
  within,
} from "#test/reader.ts";

export interface ZoomReport {
  readonly onThePage: number;
  readonly onTheBar: number;
  readonly onAButton: number;
}

type Point = readonly [x: number, y: number];

const FAR = 240;
const NEAR = 120;
const STEPS = 12;

const middleOf = (element: Element): Point => {
  const { x, y, width, height } = element.getBoundingClientRect();
  return [x + width / 2, y + height / 2];
};

/** The browser sends a touch to the element where it began. */
class Fingers {
  readonly #targets: readonly Element[];
  #points: readonly Point[];

  constructor(points: readonly Point[]) {
    this.#points = points;
    this.#targets = points.map((at) => document.elementFromPoint(...at)!);
  }

  #touch(identifier: number): Touch {
    const [clientX, clientY] = this.#points[identifier]!;
    const target = this.#targets[identifier]!;
    const screen = { screenX: clientX, screenY: clientY };
    return new Touch({ identifier, target, clientX, clientY, ...screen });
  }

  #send(type: string, changed: readonly number[], down: readonly number[]) {
    for (const target of new Set(changed.map((id) => this.#targets[id]!)))
      target.dispatchEvent(
        new TouchEvent(type, {
          bubbles: true,
          cancelable: true,
          touches: down.map((id) => this.#touch(id)),
          changedTouches: changed
            .filter((id) => this.#targets[id] === target)
            .map((id) => this.#touch(id)),
        }),
      );
  }

  down(): void {
    for (const id of this.#points.keys())
      this.#send("touchstart", [id], [...this.#points.keys()].slice(0, id + 1));
  }

  move(points: readonly Point[]): void {
    this.#points = points;
    const all = [...points.keys()];
    this.#send("touchmove", all, all);
  }

  up(): void {
    this.#send("touchend", [...this.#points.keys()], []);
  }
}

async function zoomedBy(reader: PdfReader, lower: Point): Promise<number> {
  reader.set({ zoom: "page-width" });
  await within("the page width", reader.settled());
  const { scale } = reader.state.get();
  const [x, y] = lower;
  const at = (distance: number): readonly Point[] => {
    const inwards = (FAR - distance) / 2;
    return [
      [x, y - FAR + inwards],
      [x, y - inwards],
    ];
  };
  const fingers = new Fingers(at(FAR));
  fingers.down();
  for (let step = 1; step <= STEPS; step++) {
    fingers.move(at(FAR + ((NEAR - FAR) * step) / STEPS));
    await frame();
  }
  fingers.up();
  await within("the zoom", reader.settled());
  return reader.state.get().scale / scale;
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
  return {
    onThePage: await zoomedBy(reader, [x, bar.top - 20]),
    onTheBar: await zoomedBy(reader, [x, bar.top + 20]),
    onAButton: await zoomedBy(reader, middleOf(part(reader, "display"))),
  };
}
