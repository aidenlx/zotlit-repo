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

export const passageLabel = (place: string | null, quote: string): string =>
  [place, quoteStart(quote)].filter(Boolean).join(" · ");

/** Live Preview ends the text of a link at a `]`, also at an escaped one. */
const withoutBrackets = (text: string): string =>
  text.replaceAll("[", "(").replaceAll("]", ")");

/** `@` starts a Pandoc citation. */
const MARKUP = /[\\`*_<~=$%^|#@&]/g;

export const escapeLinkText = (text: string): string =>
  withoutBrackets(text).replaceAll(MARKUP, String.raw`\$&`);

export const markdownLink = (label: string, address: string): string =>
  `[${escapeLinkText(label)}](${address})`;

/** A wikilink has no escape: Live Preview leaves a `|` out. */
export const wikilinkAlias = (text: string): string =>
  withoutBrackets(text).replaceAll("|", "/");
