import type { NoteScanRecord } from "./scan-note.ts";

export interface IndexedKeys {
  readonly citekeys: readonly string[];
  readonly wikilinks: readonly string[];
  readonly annotations: readonly string[];
  readonly annotationCitations: readonly string[];
}

export interface KeyChange {
  readonly added: readonly string[];
  readonly removed: readonly string[];
}

export type KeyKind = keyof IndexedKeys;

export const KEY_KINDS: readonly KeyKind[] = [
  "citekeys",
  "wikilinks",
  "annotations",
  "annotationCitations",
];

export type IndexedFields = Pick<
  NoteScanRecord,
  "citekeys" | "wikilinks" | "annotations"
>;

export function indexedKeys(record: IndexedFields | undefined): IndexedKeys {
  return {
    citekeys: distinct(record?.citekeys.map(({ raw }) => raw)),
    wikilinks: distinct(record?.wikilinks.map(({ raw }) => raw)),
    annotations: distinct(
      record?.annotations.map(({ indexedKey }) => indexedKey),
    ),
    annotationCitations: distinct(
      record?.annotations.flatMap(({ indexedKey, form }) =>
        form === "citation" ? [indexedKey] : [],
      ),
    ),
  };
}

function distinct(keys: readonly string[] | undefined): string[] {
  return [...new Set(keys)];
}

export function keyChange(
  previous: readonly string[],
  next: readonly string[],
): KeyChange {
  const before = new Set(previous);
  const after = new Set(next);
  return {
    added: next.filter((key) => !before.has(key)),
    removed: previous.filter((key) => !after.has(key)),
  };
}

export class KeyDigest {
  #low = 0;
  #high = 0;

  add(kind: KeyKind, key: string): void {
    const [low, high] = keyHash(kind, key);
    this.#low = (this.#low + low) >>> 0;
    this.#high = (this.#high + high) >>> 0;
  }

  remove(kind: KeyKind, key: string): void {
    const [low, high] = keyHash(kind, key);
    this.#low = (this.#low - low) >>> 0;
    this.#high = (this.#high - high) >>> 0;
  }

  get value(): string {
    return (
      this.#high.toString(16).padStart(8, "0") +
      this.#low.toString(16).padStart(8, "0")
    );
  }
}

export function keyDigest(keys: IndexedKeys): string {
  const digest = new KeyDigest();
  for (const kind of KEY_KINDS)
    for (const key of keys[kind]) digest.add(kind, key);
  return digest.value;
}

export function textDigest(text: string): string {
  const [low, high] = textHash(text);
  return high.toString(16).padStart(8, "0") + low.toString(16).padStart(8, "0");
}

function keyHash(kind: KeyKind, key: string): readonly [number, number] {
  return textHash(`${kind}\x00${key}`);
}

function textHash(text: string): readonly [number, number] {
  let low = 0x811c9dc5;
  let high = 0x01000193;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    low = Math.imul(low ^ code, 0x01000193);
    high = Math.imul(high ^ code, 0x5bd1e995);
  }
  return [low >>> 0, high >>> 0];
}
