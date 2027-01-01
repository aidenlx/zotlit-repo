export function turnWheelOn(scroller: HTMLElement, event: WheelEvent): void {
  if (event.ctrlKey || event.metaKey) return;
  event.preventDefault();
  const { deltaX: left, deltaY: top } = event;
  scroller.scrollBy({ left, top, behavior: "instant" });
}
