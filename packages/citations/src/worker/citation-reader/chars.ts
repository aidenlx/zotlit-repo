// Haskell's character classes.
const ALNUM = /^[\p{L}\p{N}]$/u;
const LETTER = /^\p{L}$/u;
const PUNCTUATION = /^\p{P}$/u;
const cache = new Map<number, number>();

function classOf(c: number): number {
  let k = cache.get(c);
  if (k === undefined) {
    const s = String.fromCodePoint(c);
    k =
      (ALNUM.test(s) ? 1 : 0) |
      (LETTER.test(s) ? 2 : 0) |
      (PUNCTUATION.test(s) ? 4 : 0) |
      (/^\p{Zs}$/u.test(s) ? 8 : 0);
    cache.set(c, k);
  }
  return k;
}
const ascii = new Uint8Array(128);
for (let c = 0; c < 128; c++)
  ascii[c] = classOf(c) | (c >= 9 && c <= 13 ? 8 : 0);

const get = (c: number) => (c < 128 ? ascii[c]! : classOf(c));
export const isAlnum = (c: number) => (get(c) & 1) !== 0;
export const isLetter = (c: number) => (get(c) & 2) !== 0;
export const isPunctuation = (c: number) => (get(c) & 4) !== 0;
export const isSpace = (c: number) => (get(c) & 8) !== 0;
export const isDigit = (c: number) => c >= 48 && c <= 57;
export const isLower = (c: number) => c >= 97 && c <= 122;
export const isUpper = (c: number) => c >= 65 && c <= 90;
