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
