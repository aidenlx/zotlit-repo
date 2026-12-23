import { inject } from "vitest";

import type { Answer, Party } from "./bridge.ts";
import type { PageContext, RecordedEvent } from "./page/main.ts";

/** A point of the page, in CSS pixels from its top left corner, which are also the points of the screen. */
export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface Box extends Point {
  readonly width: number;
  readonly height: number;
}

/** `Request` of Driver.swift decodes it: one key, the name of the case. */
type Gesture =
  | { readonly tap: { readonly at: Point } }
  | { readonly doubleTap: { readonly at: Point } }
  | { readonly press: { readonly at: Point; readonly seconds: number } }
  | {
      readonly drag: {
        readonly from: Point;
        readonly to: Point;
        readonly pressSeconds: number;
        /** Points per second. */
        readonly speed: number;
      };
    }
  | { readonly pinch: { readonly scale: number } };

type DriverRequest = Gesture | { readonly screenshot: Record<string, never> };

const ANSWER_MS = 60_000;
/** iOS starts a selection after a press of about 0.5 s. */
const LONG_PRESS_SECONDS = 0.8;

async function post(path: string, body: unknown): Promise<unknown> {
  const response = await fetch(`${inject("iosReader").origin}${path}`, {
    method: "POST",
    body: JSON.stringify(body),
  });
  const answer = (await response.json()) as Answer;
  if ("error" in answer) throw new Error(answer.error);
  return answer.value;
}

async function ask(party: Party, request: unknown): Promise<unknown> {
  return post(`/ask/${party}`, { request, timeoutMs: ANSWER_MS });
}

async function askDriver(request: DriverRequest): Promise<unknown> {
  return ask("driver", request);
}

/** Opens a PDF of the Fixture, such as `sandve-2013/sandve-2013.pdf`, in a new load of the page, and waits until the Reader has drawn it. */
export async function openPdf(pdf: string): Promise<void> {
  await post("/open", { pdf, timeoutMs: ANSWER_MS });
}

/** Runs the callback in the page. It can use only its two arguments and the globals of the page, and its result goes through JSON. */
export async function inReader<A, R>(
  callback: (context: PageContext, args: A) => R | Promise<R>,
  args: A,
): Promise<R> {
  return (await ask("page", { source: callback.toString(), args })) as R;
}

/** The box of `word` in the first line of the shown text that contains `line`. White space does not count. */
export async function wordBox(line: string, word = line): Promise<Box> {
  return inReader(
    ({ reader }, { line, word }) => {
      const plain = (text: string) => text.replaceAll(/\s/g, "");
      for (const { textLayer } of reader.renderedPages()) {
        if (!textLayer) continue;
        const places: { node: Text; offset: number }[] = [];
        let text = "";
        const walker = document.createTreeWalker(
          textLayer,
          NodeFilter.SHOW_TEXT,
        );
        while (walker.nextNode()) {
          const node = walker.currentNode as Text;
          for (let offset = 0; offset < node.data.length; offset++) {
            const char = plain(node.data[offset]!);
            if (char === "") continue;
            text += char;
            places.push({ node, offset });
          }
        }
        const lineAt = text.indexOf(plain(line));
        const wordAt = plain(line).indexOf(plain(word));
        if (lineAt === -1 || wordAt === -1) continue;
        const first = places[lineAt + wordAt]!;
        const last = places[lineAt + wordAt + plain(word).length - 1]!;
        const range = document.createRange();
        range.setStart(first.node, first.offset);
        range.setEnd(last.node, last.offset + 1);
        const { x, y, width, height } = range.getBoundingClientRect();
        return { x, y, width, height };
      }
      throw new Error(`The shown pages have no "${word}" in "${line}"`);
    },
    { line, word },
  );
}

export function center({ x, y, width, height }: Box): Point {
  return { x: x + width / 2, y: y + height / 2 };
}

/** Gives the events that the page got during the gesture. A test can repeat a gesture and compare them. */
async function perform(gesture: Gesture): Promise<readonly RecordedEvent[]> {
  const before = await inReader(({ events }) => events.length, undefined);
  await askDriver(gesture);
  return inReader(({ events }, { before }) => events.slice(before), { before });
}

export async function tap(at: Point) {
  return perform({ tap: { at } });
}

export async function doubleTap(at: Point) {
  return perform({ doubleTap: { at } });
}

export async function longPress(at: Point, seconds = LONG_PRESS_SECONDS) {
  return perform({ press: { at, seconds } });
}

/** A drag that starts at once, as a scroll or the drag of a selection handle does. */
export async function drag(from: Point, to: Point, speed = 400) {
  return perform({ drag: { from, to, pressSeconds: 0.05, speed } });
}

export async function longPressDrag(from: Point, to: Point, speed = 150) {
  return perform({
    drag: { from, to, pressSeconds: LONG_PRESS_SECONDS, speed },
  });
}

/** Two fingers around the middle of the screen. A scale above 1 enlarges the page. */
export async function pinch(scale: number) {
  return perform({ pinch: { scale } });
}

/** The PNG of the whole screen. */
export async function screenshot(): Promise<Buffer> {
  const png = await askDriver({ screenshot: {} });
  return Buffer.from(png as string, "base64");
}
