/** Half a line of a note at the default line width. A wide character, as of Chinese, takes two. */
const QUOTE_COLUMNS = 40;

const WIDE = /[\p{scx=Han}\p{scx=Hira}\p{scx=Kana}\p{scx=Hang}\uff01-\uff60]/u;
const LEADING_CUT = /^…\s*/;

const WORDS = new Intl.Segmenter("und", { granularity: "word" });

const columnsOf = (text: string): number =>
  Array.from(text).reduce((sum, char) => sum + (WIDE.test(char) ? 2 : 1), 0);

function quoteStart(quote: string): string {
  const line = quote.replaceAll(/\s+/g, " ").trim().replace(LEADING_CUT, "");
  let columns = 0;
  let wordEnd = 0;
  for (const { segment, index, isWordLike } of WORDS.segment(line)) {
    columns += columnsOf(segment);
    if (columns > QUOTE_COLUMNS)
      return `${line.slice(0, wordEnd > 0 ? wordEnd : QUOTE_COLUMNS)}…`;
    const end = index + segment.length;
    if (isWordLike && line[end] !== "-") wordEnd = end;
  }
  return line;
}

/** `p. 9 · move slowly…`, as plain text. */
export const passageLabel = (place: string | null, quote: string): string =>
  [place, quoteStart(quote)].filter(Boolean).join(" · ");

/** What Obsidian reads as markup in the text of a link: a tag, a citation, math and a table cell too. */
const MARKUP = /[\\`*_[\]<~=$%^|#@&]/g;

export const escapeLinkText = (text: string): string =>
  text.replaceAll(MARKUP, String.raw`\$&`);

export const markdownLink = (label: string, address: string): string =>
  `[${escapeLinkText(label)}](${address})`;

/** A wikilink has no escape for the characters that end its alias. */
export const wikilinkAlias = (text: string): string =>
  text.replaceAll("[", "(").replaceAll("]", ")").replaceAll("|", "/");
