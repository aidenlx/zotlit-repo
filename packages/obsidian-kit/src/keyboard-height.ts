/** What the keyboard of a phone covers, in pixels. The window keeps its height under it. */
export function keyboardHeight(doc: Document): number {
  const height = Number.parseFloat(
    doc.win
      .getComputedStyle(doc.documentElement)
      .getPropertyValue("--keyboard-height"),
  );
  return Number.isNaN(height) ? 0 : height;
}
