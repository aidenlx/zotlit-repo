import type { Sides } from "#/core/shell/free-area.ts";
import type { PdfRect } from "#/core/types.ts";
import type { PageView } from "#/core/viewer/viewer.ts";

export function clientFrame(element: HTMLElement) {
  const bounds = element.getBoundingClientRect();
  const { offsetWidth, clientLeft, clientTop } = element;
  const scale = offsetWidth === 0 ? 1 : bounds.width / offsetWidth;
  const left = bounds.left + clientLeft * scale;
  const top = bounds.top + clientTop * scale;
  return {
    bounds,
    scale,
    localX: (x: number) => (x - left) / scale,
    localY: (y: number) => (y - top) / scale,
    clientX: (x: number) => left + x * scale,
    clientY: (y: number) => top + y * scale,
  };
}

export function clientBox(
  { div, viewport }: Pick<PageView, "div" | "viewport">,
  [x1, y1, x2, y2]: PdfRect,
): Sides {
  const { clientX, clientY } = clientFrame(div);
  const [ax = 0, ay = 0] = viewport.convertToViewportPoint(x1, y1) as number[];
  const [bx = 0, by = 0] = viewport.convertToViewportPoint(x2, y2) as number[];
  return {
    left: clientX(Math.min(ax, bx)),
    top: clientY(Math.min(ay, by)),
    right: clientX(Math.max(ax, bx)),
    bottom: clientY(Math.max(ay, by)),
  };
}
