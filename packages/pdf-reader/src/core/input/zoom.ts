import { FeatureTest, TouchManager } from "@zotlit/pdfjs/lib";

import { MAX_ZOOM, MIN_ZOOM } from "#/core/state/zoom.ts";

const PIXELS_PER_TICK = 30;
const LOCKOUT_MS = 1000;
const ZOOM_DELAY_MS = 400;
const DOM_DELTA_PIXEL = 0;
const CHROME_SLOP = 4;
/** iOS starts a scroll here, and no later `preventDefault()` stops it. */
const PAGE_SLOP = 10;

export interface ZoomTarget {
  readonly viewport: HTMLElement;
  readonly scroller: HTMLElement;
  readonly signal: AbortSignal;
  enabled(): boolean;
  now(): number;
  scale(): number;
  zoom(change: {
    readonly steps?: number;
    readonly scaleFactor?: number;
    readonly origin: readonly [number, number];
    readonly pan?: readonly [number, number];
    readonly drawingDelay: number;
  }): void;
  pan(dx: number, dy: number): void;
  pinchStart(): void;
}

type Pinch = [
  origin: [number, number],
  previousDistance: number,
  distance: number,
  panX: number,
  panY: number,
];

function wheelDirection(event: WheelEvent): number {
  const delta = Math.hypot(event.deltaX, event.deltaY);
  const angle = Math.atan2(event.deltaY, event.deltaX);
  return -0.25 * Math.PI < angle && angle < 0.75 * Math.PI ? -delta : delta;
}

class Accumulator {
  #ticks = 0;
  #factor = 1;

  ticks(value: number): number {
    if ((this.#ticks > 0 && value < 0) || (this.#ticks < 0 && value > 0)) {
      this.#ticks = 0;
    }
    this.#ticks += value;
    const whole = Math.trunc(this.#ticks);
    this.#ticks -= whole;
    return whole;
  }

  factor(scale: number, factor: number): number {
    if (factor === 1) return 1;
    const target = Math.min(
      MAX_ZOOM,
      Math.max(MIN_ZOOM, scale * factor * this.#factor),
    );
    const next = Math.round(target * 100) / 100;
    this.#factor = target / next;
    return next / scale;
  }

  reset(): void {
    this.#ticks = 0;
    this.#factor = 1;
  }
}

type TouchStart = Pick<
  TouchEvent,
  "cancelable" | "preventDefault" | "stopPropagation"
> &
  Readonly<Record<"touches" | "changedTouches", readonly Touch[]>>;

const isChromium = () =>
  (FeatureTest.platform as { readonly isChromium: boolean }).isChromium;

function trackPinchFingers(
  target: ZoomTarget,
  onTouchStart: (event: TouchStart) => void,
): void {
  const { viewport, scroller, signal } = target;
  const options = { passive: false, signal };
  type Point = readonly [x: number, y: number];
  const atLastTouchStart = new Map<number, Point>();
  let pageAfterThumb: Point | undefined;
  const fingersIn = (event: TouchEvent) => {
    const onPage: Touch[] = [];
    const beside: Touch[] = [];
    for (const touch of event.touches) {
      const node = touch.target as Node;
      if (scroller.contains(node)) onPage.push(touch);
      else if (viewport.contains(node)) beside.push(touch);
    }
    return {
      onPage,
      beside,
      page: onPage.length === 1 ? onPage[0] : undefined,
    };
  };
  const moved = (slop: number) => (touch: Touch) => {
    const from = atLastTouchStart.get(touch.identifier);
    if (!from) return false;
    return Math.hypot(touch.clientX - from[0], touch.clientY - from[1]) > slop;
  };
  const track = (event: TouchEvent, fingers: readonly Touch[]) =>
    onTouchStart({
      touches: fingers,
      changedTouches: fingers,
      cancelable: event.cancelable,
      preventDefault: () => event.preventDefault(),
      stopPropagation: () => event.stopPropagation(),
    });
  viewport.addEventListener(
    "touchstart",
    (event) => {
      atLastTouchStart.clear();
      for (const { identifier, clientX, clientY } of event.touches)
        atLastTouchStart.set(identifier, [clientX, clientY]);
      pageAfterThumb = undefined;
      if (!scroller.contains(event.target as Node)) return;
      const { onPage, page, beside } = fingersIn(event);
      if (page && beside.length > 0 && isChromium())
        pageAfterThumb = atLastTouchStart.get(page.identifier);
      track(event, onPage);
    },
    options,
  );
  viewport.addEventListener(
    "touchmove",
    (event) => {
      if (atLastTouchStart.size === 0 && !pageAfterThumb) return;
      const { page, beside } = fingersIn(event);
      if (!page) return;
      const joining = beside.filter(moved(CHROME_SLOP));
      if (joining.length > 0) {
        atLastTouchStart.clear();
        pageAfterThumb = undefined;
        track(event, [page, ...joining]);
        return;
      }
      if (atLastTouchStart.size > 0) {
        if (!moved(PAGE_SLOP)(page)) {
          if (isChromium() && beside.length > 0) event.preventDefault();
          return;
        }
        atLastTouchStart.clear();
      }
      if (!pageAfterThumb || !target.enabled() || event.defaultPrevented)
        return;
      if (event.cancelable) event.preventDefault();
      target.pan(
        page.clientX - pageAfterThumb[0],
        page.clientY - pageAfterThumb[1],
      );
      pageAfterThumb = [page.clientX, page.clientY];
    },
    options,
  );
}

function pinchContainer(target: ZoomTarget): HTMLElement {
  const { viewport, scroller } = target;
  const addEventListener = (
    type: string,
    listener: (event: Event | TouchStart) => void,
    options: AddEventListenerOptions,
  ) => {
    if (type === "touchstart") {
      trackPinchFingers(target, listener);
      return;
    }
    // WebKit collects an `AbortSignal.any` signal that only a listener uses, and
    // its abort then never removes the listener. pdf.js `TouchManager` keeps no
    // reference to such signals.
    const holding = Object.assign((event: Event) => listener(event), {
      signal: options.signal,
    });
    const swallowed = type === "pointerdown" || type === "pointermove";
    (swallowed ? scroller : viewport).addEventListener(type, holding, options);
  };
  return new Proxy(scroller, {
    get: (element, key): unknown =>
      key === "addEventListener" ? addEventListener : Reflect.get(element, key),
  });
}

export function bindZoomInput(target: ZoomTarget): void {
  const { viewport, signal } = target;
  const wheel = new Accumulator();
  const touch = new Accumulator();
  let lockedUntil = 0;
  viewport.addEventListener(
    "wheel",
    (event) => {
      const now = target.now();
      const scaleFactor = Math.exp(-event.deltaY / 100);
      const pinch =
        event.ctrlKey &&
        event.deltaMode === DOM_DELTA_PIXEL &&
        event.deltaX === 0 &&
        event.deltaZ === 0 &&
        Math.abs(scaleFactor - 1) < 0.05;
      if (!event.ctrlKey && !event.metaKey) {
        lockedUntil = now + LOCKOUT_MS;
        return;
      }
      event.preventDefault();
      if (!target.enabled() || now < lockedUntil) return;
      const origin = [event.clientX, event.clientY] as const;
      if (pinch) {
        target.zoom({
          scaleFactor: wheel.factor(target.scale(), scaleFactor),
          origin,
          drawingDelay: ZOOM_DELAY_MS,
        });
        return;
      }
      const delta = wheelDirection(event);
      const steps =
        event.deltaMode === DOM_DELTA_PIXEL
          ? wheel.ticks(delta / PIXELS_PER_TICK)
          : Math.abs(delta) >= 1
            ? Math.sign(delta)
            : wheel.ticks(delta);
      if (steps !== 0) {
        target.zoom({ steps, origin, drawingDelay: ZOOM_DELAY_MS });
      }
    },
    { passive: false, signal },
  );
  new TouchManager({
    container: pinchContainer(target),
    isPinchingDisabled: () => !target.enabled(),
    onPinchStart: () => target.pinchStart(),
    onPinching: (
      ...[origin, previousDistance, distance, panX, panY]: Pinch
    ) => {
      target.zoom({
        scaleFactor: touch.factor(target.scale(), distance / previousDistance),
        origin,
        pan: [panX, panY],
        drawingDelay: ZOOM_DELAY_MS,
      });
    },
    onPinchEnd: () => touch.reset(),
    onPanning: (dx: number, dy: number) => target.pan(dx, dy),
    signal,
  });
}
