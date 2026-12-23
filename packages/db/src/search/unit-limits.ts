export const UNIT_TERMS = 16;
export const UNIT_PHRASE_TOKENS = 12;
export const UNIT_PREFIX_OR_TERMS = 12;
export const UNIT_WINDOW = 2000;

/** The fewest characters of a word that also matches the start of a longer word. Without an index of its prefixes, FTS5 holds the matches of all those longer words in memory, so a text needs more of them than the short record of a paper. */
export const PAPER_START = 1;
export const TEXT_START = 3;
/** For the engine of a phone or a tablet. The index of word starts keeps a search of 3 letters inside its budget of 8 MiB too: it takes up to 5.8 MiB. */
export const MOBILE_TEXT_START = 4;

/** FTS5 keeps the matches of each word start of this length. A longer start has fewer matches, so an index of its own costs more disk than the time that it saves. */
export const UNIT_PREFIX_LENGTHS: readonly number[] = [TEXT_START];
