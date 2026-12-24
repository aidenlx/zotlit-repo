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
/** For a phone or a tablet. A start of 3 letters also fits the budget of 8 MiB for a search, but the change to 3 waits for a run on a device. */
export const MOBILE_TEXT_START = 4;

/** FTS5 stores the matches of each word start of this length. An index of longer starts too takes more disk and saves only a few milliseconds, because they have fewer matches. */
export const UNIT_PREFIX_LENGTHS: readonly number[] = [TEXT_START];
