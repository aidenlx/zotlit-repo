import { slideTo, toolWidth } from "#/core/shell/lane.ts";

const FADE_PX = 24;

interface LaneTools {
  readonly count: number;
  readonly chosen: number | null;
  readonly upright: boolean;
  readonly toolsShareRoom: boolean;
}

export class SlidingLane implements Disposable {
  readonly #element: HTMLElement;
  readonly #observer: ResizeObserver;
  #tools: LaneTools | null = null;
  #room = 0;

  constructor(element: HTMLElement) {
    this.#element = element;
    const { ResizeObserver } = element.ownerDocument.defaultView!;
    this.#observer = new ResizeObserver(() => {
      const { room } = this.#extent();
      if (room !== this.#room) this.#fit("instant");
    });
    this.#observer.observe(element);
  }

  show(tools: LaneTools): void {
    const isFirst = this.#tools === null;
    this.#tools = tools;
    this.#fit(isFirst ? "instant" : "smooth");
  }

  fade(): void {
    const { from, room, length } = this.#extent();
    const { style } = this.#element;
    const fadeOf = (hidden: number) =>
      `${Math.min(FADE_PX, Math.max(0, hidden))}px`;
    style.setProperty("--zpr-fade-start", fadeOf(from));
    style.setProperty("--zpr-fade-end", fadeOf(length - room - from));
  }

  [Symbol.dispose](): void {
    this.#observer.disconnect();
  }

  #extent() {
    const lane = this.#element;
    return this.#tools?.upright
      ? {
          from: lane.scrollTop,
          room: lane.clientHeight,
          length: lane.scrollHeight,
        }
      : {
          from: lane.scrollLeft,
          room: lane.clientWidth,
          length: lane.scrollWidth,
        };
  }

  #fit(behavior: ScrollBehavior): void {
    const lane = this.#element;
    const { room, from } = this.#extent();
    const first = lane.firstElementChild as HTMLElement | null;
    if (!this.#tools || !first || room === 0) return;
    this.#room = room;
    const { count, chosen, upright, toolsShareRoom } = this.#tools;
    if (toolsShareRoom)
      lane.style.setProperty("--zpr-tool", `${toolWidth(room, count)}px`);
    const tool = upright ? first.offsetHeight : first.offsetWidth;
    const to =
      chosen === null ? null : slideTo(chosen, { tool, count, room, from });
    if (to !== null)
      lane.scrollTo({ [upright ? "top" : "left"]: to, behavior });
    this.fade();
  }
}
