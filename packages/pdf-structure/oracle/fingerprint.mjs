/** @param {number} value */
function round(value) {
  return Math.round(value * 1e6) / 1e6;
}

/**
 * @param {{
 *   offset: number;
 *   c: string;
 *   u: string;
 *   rect: readonly number[];
 *   inlineRect: readonly number[];
 *   rotation: number;
 *   baseline: number;
 *   fontSize: number;
 *   fontName: string;
 *   spaceAfter?: boolean;
 *   wordBreakAfter?: boolean;
 *   lineBreakAfter?: boolean;
 *   paragraphBreakAfter?: boolean;
 *   ignorable?: boolean;
 * }} char
 * @returns {string}
 */
export function fingerprint(char) {
  return [
    char.offset,
    char.c,
    char.u,
    char.rect.map(round).join(","),
    char.inlineRect.map(round).join(","),
    char.rotation,
    round(char.baseline),
    round(char.fontSize),
    char.fontName,
    char.spaceAfter ? "S" : "",
    char.wordBreakAfter ? "W" : "",
    char.lineBreakAfter ? "L" : "",
    char.paragraphBreakAfter ? "P" : "",
    char.ignorable ? "I" : "",
  ].join("|");
}
