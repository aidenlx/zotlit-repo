export const UNIT_TERMS = 16;
export const UNIT_PHRASE_TOKENS = 12;
export const UNIT_PREFIX_LENGTHS: readonly number[] = [5];
export const UNIT_PREFIX_OR_TERMS = 12;
export const UNIT_WINDOW = 2000;

/** The fewest characters of a word that also matches the start of a longer word. Without an index of its prefixes, FTS5 holds the matches of all those longer words in memory, so a text needs more of them than the short record of a paper. */
export const PAPER_START = 1;
export const TEXT_START = 3;
/** For the engine of a phone or a tablet, which has a budget of 8 MiB for a search: with 3 letters, a search of 30,000 papers with many shared word starts takes 10 MiB. */
export const MOBILE_TEXT_START = 4;
