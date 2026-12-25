import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";

import { hostLibrary } from "@zotlit/search-tokenizer/libraries.ts";
import { searchFold } from "@zotlit/shared/search-fold";
import { isUnspaced } from "@zotlit/shared/text-norm";

import { loadSearchTokenizer } from "./search-tokenizer.ts";

const TOKENIZER = hostLibrary();
const CODE_POINTS = 0x110000;
const BLOCK = 0x1000;
/** Symbols such as ℃ are not here: the tokenizer makes each a token because it folds to letters. */
const LETTER_MARK_OR_NUMBER = /[\p{L}\p{M}\p{N}]/u;

it.skipIf(TOKENIZER === null)(
  "makes a token of each character that TypeScript finds in the table of unspaced scripts, and of no other",
  () => {
    using sqlite = new DatabaseSync(":memory:", { allowExtension: true });
    loadSearchTokenizer(sqlite, TOKENIZER!);
    const tokens = sqlite.prepare("select zot_tokens(?) as tokens");
    const differ: string[] = [];
    let read = 0;
    for (let first = 0; first < CODE_POINTS; first += BLOCK) {
      const characters = Array.from({ length: BLOCK }, (_, at) => first + at)
        .map((code) => ({ code, character: String.fromCodePoint(code) }))
        .filter(
          ({ code, character }) =>
            LETTER_MARK_OR_NUMBER.test(character) || isUnspaced(code),
        );
      const text = characters
        .map(({ character }) => `x${character}x`)
        .join(" ");
      const found = JSON.parse(
        String(tokens.get(text)!.tokens),
      ) as readonly (readonly [string, number, number])[];
      const starts = new Set(found.map(([, start]) => start));
      let at = 0;
      for (const { code, character } of characters) {
        const start = at + 1;
        const end = start + Buffer.byteLength(character);
        at = end + 2;
        read++;
        if ((starts.has(start) && starts.has(end)) !== isUnspaced(code))
          differ.push(code.toString(16));
      }
    }
    expect(read).toBeGreaterThan(140_000);
    expect(differ).toEqual([]);
  },
);

it.skipIf(TOKENIZER === null)(
  "folds each letter, mark and number as TypeScript does",
  () => {
    using sqlite = new DatabaseSync(":memory:", { allowExtension: true });
    loadSearchTokenizer(sqlite, TOKENIZER!);
    const fold = sqlite.prepare("select zot_fold(?) as folded");
    const characters = Array.from({ length: CODE_POINTS }, (_, code) =>
      String.fromCodePoint(code),
    ).filter((character) => LETTER_MARK_OR_NUMBER.test(character));
    expect(characters.length).toBeGreaterThan(140_000);
    expect(
      characters.filter(
        (character) => fold.get(character)!.folded !== searchFold(character),
      ),
    ).toEqual([]);
  },
);
