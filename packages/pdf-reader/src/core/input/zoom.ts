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
  finishZoom(): void;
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
  const beside = new Map<number, readonly [x: number, y: number]>();
  let page: { id: number; x: number; y: number } | undefined;
  const joining = (touch: Touch) => {
    const from = beside.get(touch.identifier);
    if (!from) return false;
    return (
      Math.hypot(touch.clientX - from[0], touch.clientY - from[1]) > CHROME_SLOP
    );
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
      page = undefined;
      beside.clear();
      const onPage: Touch[] = [];
      for (const touch of event.touches) {
        const node = touch.target as Node;
        if (scroller.contains(node)) onPage.push(touch);
        else if (viewport.contains(node))
          beside.set(touch.identifier, [touch.clientX, touch.clientY]);
      }
      if (scroller.contains(event.target as Node)) track(event, onPage);
      const finger = onPage[0];
      if (finger && onPage.length === 1 && beside.size > 0)
        page = { id: finger.identifier, x: finger.clientX, y: finger.clientY };
    },
    options,
  );
  viewport.addEventListener(
    "touchmove",
    (event) => {
      if (!page) return;
      const { id } = page;
      const touches = [...event.touches];
      const finger = touches.find((touch) => touch.identifier === id);
      if (!finger) return;
      const dx = finger.clientX - page.x;
      const dy = finger.clientY - page.y;
      if (beside.size > 0) {
        const moving = touches.filter(joining);
        if (moving.length > 0) {
          page = undefined;
          track(event, [finger, ...moving]);
          return;
        }
        if (Math.hypot(dx, dy) <= PAGE_SLOP) {
          if (isChromium() && event.cancelable) event.preventDefault();
          return;
        }
        beside.clear();
      }
      if (
        !isChromium() ||
        !event.cancelable ||
        event.defaultPrevented ||
        !target.enabled()
      )
        return;
      event.preventDefault();
      target.pan(dx, dy);
      page.x = finger.clientX;
      page.y = finger.clientY;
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
  let pinchChangedScale = false;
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
      const scaleFactor = touch.factor(
        target.scale(),
        distance / previousDistance,
      );
      pinchChangedScale ||= scaleFactor !== 1;
      target.zoom({
        scaleFactor,
        origin,
        pan: [panX, panY],
        drawingDelay: ZOOM_DELAY_MS,
      });
    },
    onPinchEnd: () => {
      touch.reset();
      if (!pinchChangedScale) return;
      pinchChangedScale = false;
      if (target.enabled()) target.finishZoom();
    },
    onPanning: (dx: number, dy: number) => target.pan(dx, dy),
    signal,
  });
}
