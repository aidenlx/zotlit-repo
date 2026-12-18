/** mulberry32. */
export function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** The characters where V8 and RE2 can differ: case, white space, line ends, surrogates. */
const HARD = [
  ...[
    0x61, 0x41, 0x73, 0x53, 0x17f, 0x6b, 0x4b, 0x212a, 0x20, 0xa0, 0x3000, 0x09,
    0x0a, 0x0d, 0x2028, 0x2029, 0x1f600, 0x6f22, 0x31, 0x5f, 0x2d, 0x2e, 0xe9,
  ].map((point) => String.fromCodePoint(point)),
  String.fromCharCode(0xd83d),
];
const SYNTAX = new Set("\\^$.|?*+()[]{}/-");
const ESCAPES: Record<string, string> = {
  "\n": "\\n",
  "\r": "\\r",
  "\t": "\\t",
};
const RANGES = [
  ["a", "z"],
  ["A", "Z"],
  ["0", "9"],
  ["k", "s"],
  ["\\t", "\\r"],
  [String.fromCodePoint(0xe0), String.fromCodePoint(0xff)],
];
const SETS = ["\\d", "\\w", "\\s", "\\D", "\\W", "\\S"];
const PROPERTIES = ["\\p{L}", "\\p{Lu}", "\\P{Ll}", "\\p{Script=Han}"];
export const FLAG_SET = ["g", "i", "s", "u", "y", "d"];
const MODIFIERS = ["i", "-i", "s", "-s", "m", "-m", "i-s", "ms-i"];

export class PatternMaker {
  #names = 0;
  readonly random: () => number;
  readonly unicode: boolean;

  constructor(random: () => number, unicode: boolean) {
    this.random = random;
    this.unicode = unicode;
  }

  pick<T>(items: readonly T[]): T {
    return items[Math.floor(this.random() * items.length)] as T;
  }

  literal(inClass: boolean): string {
    const character = this.pick(HARD);
    if (character in ESCAPES) return ESCAPES[character] ?? character;
    return SYNTAX.has(character) || (inClass && character === "^")
      ? `\\${character}`
      : character;
  }

  characterClass(): string {
    const items: string[] = [];
    for (let count = 1 + Math.floor(this.random() * 3); count > 0; count--) {
      const roll = this.random();
      if (roll < 0.4) items.push(this.literal(true));
      else if (roll < 0.7) items.push(this.pick(RANGES).join("-"));
      else
        items.push(this.pick(this.unicode && roll > 0.9 ? PROPERTIES : SETS));
    }
    return `[${this.random() < 0.3 ? "^" : ""}${items.join("")}]`;
  }

  quantifier(): string {
    const lazy = this.random() < 0.3 ? "?" : "";
    const low = Math.floor(this.random() * 3);
    const high = low + Math.floor(this.random() * 3);
    return (
      this.pick(["*", "+", "?", `{${low}}`, `{${low},}`, `{${low},${high}}`]) +
      lazy
    );
  }

  element(depth: number): [source: string, quantifiable: boolean] {
    const roll = this.random();
    if (depth <= 0 || roll < 0.35) return [this.literal(false), true];
    if (roll < 0.45) return [this.characterClass(), true];
    if (roll < 0.52) return [".", true];
    if (roll < 0.6)
      return [this.pick(this.unicode ? [...SETS, ...PROPERTIES] : SETS), true];
    if (roll < 0.68) return [this.pick(["^", "$", "\\b", "\\B"]), false];
    if (roll < 0.72) return [`(?:${this.alternation(depth - 1)})`, true];
    if (roll < 0.76)
      return [
        `(?${this.pick(MODIFIERS)}:${this.alternation(depth - 1)})`,
        true,
      ];
    if (roll < 0.86) return [`(${this.alternation(depth - 1)})`, true];
    if (roll < 0.92) {
      const name = `n${this.#names++}`;
      return [`(?<${name}>${this.alternation(depth - 1)})`, true];
    }
    return [
      `(?<${this.random() < 0.5 ? "=" : "!"}${this.alternation(depth - 1)})`,
      false,
    ];
  }

  sequence(depth: number): string {
    let out = "";
    for (let count = 1 + Math.floor(this.random() * 3); count > 0; count--) {
      const [element, quantifiable] = this.element(depth);
      out +=
        quantifiable && this.random() < 0.35
          ? element + this.quantifier()
          : element;
    }
    return out;
  }

  alternation(depth: number): string {
    const parts = [this.sequence(depth)];
    while (this.random() < 0.25) parts.push(this.sequence(depth));
    return parts.join("|");
  }
}

export function text(
  random: () => number,
  alphabet: readonly string[] = HARD,
): string {
  let out = "";
  for (let count = Math.floor(random() * 9); count > 0; count--)
    out += alphabet[Math.floor(random() * alphabet.length)];
  return out;
}

/** So that more parts of the pattern match. */
export function textFor(random: () => number, source: string): string {
  const named = HARD.filter((character) => source.includes(character));
  return text(random, named.length > 0 ? named : HARD);
}
