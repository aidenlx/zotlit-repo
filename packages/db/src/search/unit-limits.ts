export const UNIT_TERMS = 16;
export const UNIT_PHRASE_TOKENS = 12;
export const UNIT_PREFIX_OR_TERMS = 12;
export const UNIT_WINDOW = 2000;

/** The fewest characters of a word that also matches the start of a longer word. Without an index of its prefixes, FTS5 holds the matches of all those longer words in memory, so a text needs more of them than the short record of a paper. */
export const PAPER_START = 1;
export const TEXT_START = 3;
/** The least length of the ends in an ends table, and so the fewest letters that it finds inside a word. A long text needs 4, because 3 typed letters are inside a word on about a third of all PDF pages. */
export const PAPER_INSIDE = 3;
export const TEXT_INSIDE = 4;

/** A word this short is often an acronym (CI, BEH), and many longer words start with its letters. So a hit of any kind with the whole word comes before a paper whose record has only a longer word, if the whole word is common (`COMMON_WORD_SHARE`). */
export const SHORT_WORD = 3;
/** The least share of the texts that a short word matches in which the whole word stands, for the word to be common. Below it, the letters are more often the start of a longer word that the person did not finish. */
export const COMMON_WORD_SHARE = 0.1;

/** The fewest letters of a typed word that also match the start of a longer word, and those that also match inside one. */
export interface WordLengths {
  readonly start: number;
  readonly inside: number;
}

/** For a phone or a tablet. A start of 3 letters also fits the budget of 8 MiB for a search, but the change to 3 waits for a run on a device. */
export const MOBILE_TEXT_START = 4;

export const PAPER_LENGTHS: WordLengths = {
  start: PAPER_START,
  inside: PAPER_INSIDE,
};

export const textLengths = (start = TEXT_START): WordLengths => ({
  start,
  inside: TEXT_INSIDE,
});

/** FTS5 stores the matches of each word start of this length. An index of longer starts too takes more disk and saves only a few milliseconds, because they have fewer matches. */
export const UNIT_PREFIX_LENGTHS: readonly number[] = [TEXT_START];
