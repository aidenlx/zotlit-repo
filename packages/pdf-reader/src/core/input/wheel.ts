/** Gives a wheel event of a control that lies over the scroller to the scroller. */
export function turnWheelOn(scroller: HTMLElement, event: WheelEvent): void {
  event.preventDefault();
  const scrolls = scroller.dispatchEvent(new WheelEvent(event.type, event));
  if (!scrolls) return;
  const { deltaX: left, deltaY: top } = event;
  scroller.scrollBy({ left, top, behavior: "instant" });
}
