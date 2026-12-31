// The notes of the placement corpus: each inline kind in each container, with a citation at each position around it.
// A written citation stands between ⟦ and ⟧ here; `written` gives its range in the note.
import {
  P,
  W,
  knownKinds,
  moreContainers,
  moreKinds,
  notes,
  site,
} from "./placement-more-cases.mjs";

const channel = "https://medium.com/@user/post";

/** `tight` puts no space beside the element, `before` and `after` are text at the start and the end of the note, `prefix: false` keeps the element out of a citation. */
const kinds = {
  plain: "word",
  "cjk-tight": { text: "参见", tight: true },
  emoji: "👩‍👩‍👧 😀",
  "link-text-at": `[text @ work](${site})`,
  "link-text-handle": `[@smith post](${site})`,
  "link-text-citekey": { text: `[@${W}](${site})`, prefix: false },
  "link-text-citation": {
    text: `[see [@${W}, p. 9]](${site})`,
    prefix: false,
  },
  "link-href-equal": `[${channel}](${channel})`,
  "link-mail-equal": "[ann@example.org](mailto:ann@example.org)",
  "link-mail-text": "[Ann](mailto:ann@example.org)",
  "link-file-at": "[text](<Note @x.md>)",
  "link-reference-at": { text: "[text @ x][r]", after: `[r]: ${site}` },
  "autolink-url": "<https://ex.org/@me>",
  "autolink-mail": "<you@example.org>",
  "url-bare": `${channel}`,
  "url-bare-plain": "https://ex.org/a_b",
  "url-bare-accent": "https://www.youtube.com/@rené",
  "url-bare-cjk": "https://www.youtube.com/@日本語チャンネル",
  "url-bare-punctuation": "(https://x.com/@a_b).",
  "url-bare-www": "www.example.org/@me",
  "mail-bare": "me@example.org",
  wikilink: "[[Note name]]",
  "wikilink-alias": "[[Note name|my alias]]",
  "wikilink-at": "[[@smith 2020]]",
  "wikilink-alias-at": "[[Note name|a @ b]]",
  "wikilink-heading": "[[Note name#Head]]",
  "wikilink-alias-citekey": `[[Note name|@${W}]]`,
  "embed-image": { text: "![[none.png]]", prefix: false },
  "embed-note": { text: "![[none]]", prefix: false },
  image: { text: "![a @x](none.png)", prefix: false },
  code: "`word`",
  "code-at": "`a @key b`",
  "code-citekey": `\`@${W}\``,
  "code-citation": `\`[@${W}, p. 102]\``,
  "code-escape": `\`\\@${W}\``,
  "code-backtick": "``a`b``",
  "code-backtick-at": "``a ` @b``",
  highlight: "==word==",
  "highlight-color": "==🔴 word==",
  strikethrough: "~~word~~",
  emphasis: "*word*",
  strong: "**word**",
  "emphasis-underscore": "_word_",
  "emphasis-triple": "***word***",
  "emphasis-nested": "*a **b** c*",
  "emphasis-citation": { text: `**see ⟦[@${W}, p. 109]⟧**`, prefix: false },
  "highlight-citation": { text: `==see ⟦[@${W}, p. 109]⟧ x==`, prefix: false },
  "highlight-key": { text: `==shown by ⟦@${P}⟧==`, prefix: false },
  "strikethrough-citation": { text: `~~⟦@${W} [p. 109]⟧~~`, prefix: false },
  math: "$x < y$",
  "math-at": "$a@b$",
  "math-citation": `$[@${W}]$`,
  "math-display-inline": "$$y@z$$",
  "html-br": { text: "one<br>two", tight: false },
  "html-br-tight": { text: "<br>", tight: true },
  "html-br-end": { text: "one<br>", tight: true },
  // Pandoc reads the first key as `<key><br`, so only the second key is a citation.
  "html-br-keys": {
    text: `@${P}<br>⟦@${W}⟧ says`,
    before: `⟦@${P}⟧ says.`,
    prefix: false,
  },
  "html-span": "<span>word</span>",
  "html-span-at": '<span title="@x">wo@rd</span>',
  "html-span-citation": {
    text: `<span>see ⟦[@${W}, p. 109]⟧</span>`,
    prefix: false,
  },
  "html-underline": "<u>word</u>",
  "html-comment": "a <!-- @x -->",
  "escape-at": `\\@${W}`,
  "escape-brackets": "\\[x\\]",
  "escape-citation": { text: `\\[⟦@${W}⟧, p. 102\\]`, prefix: false },
  "escape-mixed": "a \\_ b \\< c \\* d",
  "entity-at": `&amp; &#64;x`,
  "quotes-straight": "\"word\" it's 'x' -- a --- b ...",
  "quotes-curly": "“引用”——完…",
  "footnote-reference": {
    text: "word[^1]",
    after: "[^1]: Only text qnote.",
    prefix: false,
  },
  "footnote-reference-citation": {
    text: "word[^1]",
    after: `[^1]: Note ⟦[@${P}, p. 108]⟧ qnote.`,
    prefix: false,
  },
  "footnote-inline": { text: "word^[only text]", prefix: false },
  "footnote-inline-citation": {
    text: `word^[inner ⟦[@${P}, p. 109]⟧ x]`,
    prefix: false,
  },
  tag: "#tag",
  "tag-nested": "#a/b",
  "break-spaces": "one  \ntwo",
  "break-backslash": "one\\\ntwo",
  "break-soft": "one\ntwo",
  "break-soft-start": { text: "one\n", tight: true },
  "comment-text": "%% hid %%",
  "comment-escape": { text: `%% \\@${W} %%`, prefix: false },
  "comment-at": { text: "%% @x %%", prefix: false },
  "comment-citation": { text: `%% ⟦[@${P}, p. 109]⟧ %%`, prefix: false },
  "citation-split": { text: `⟦[see @${P},\np. 109]⟧`, prefix: false },
  "citation-split-textual": { text: `⟦@${P}\n[p. 109]⟧`, prefix: false },
  "citation-split-group": {
    text: `⟦[@${P}, p. 109;\nalso @${W}, p. 110]⟧`,
    prefix: false,
  },
  "citation-textual": { text: `⟦@${P} [p. 109]⟧`, prefix: false },
  "citation-key": { text: `⟦@${P}⟧ said`, prefix: false },
  "citation-suppressed": { text: `⟦[-@${P}, p. 109]⟧`, prefix: false },
  "citation-braces": { text: `⟦@{${P}} [p. 109]⟧`, prefix: false },
  "citation-group": {
    text: `⟦[see @${P}, p. 109; also @${W}]⟧`,
    prefix: false,
  },
  "citation-suffix-markup": {
    text: `⟦[see *also* @${P}, p. 109, **not** \`x\`]⟧`,
    prefix: false,
  },
  "citation-suffix-smart": {
    text: `⟦["quoted" it's @${P}, pp. 109--110 ...]⟧`,
    prefix: false,
  },
  "citation-suffix-link": {
    text: `⟦[see [[Note name|al]] and [x](${site}) @${P}, p. 109]⟧`,
    prefix: false,
  },
  "citation-suffix-url-underscore": {
    text: `⟦[see @${P}, p. 109, https://archive.org/details/in.ernet.dli.2015_1_/page/n5]⟧`,
    prefix: false,
  },
  "citation-suffix-url-underscore-last": {
    text: `⟦[@${P}, p. 109, https://ex.org/a_1_]⟧`,
    prefix: false,
  },
  "citation-suffix-url-two": {
    text: `⟦[@${P}, p. 109, https://ex.org/_a and https://ex.org/b_]⟧`,
    prefix: false,
  },
  "citation-suffix-text-underscore": {
    text: `⟦[@${P}, p. 109, doi 10.1000/j_1_.x]⟧`,
    prefix: false,
  },
  "citation-prefix-url-underscore": {
    text: `⟦[see https://ex.org/_a_@b @${P}, p. 109]⟧`,
    prefix: false,
  },
  "citation-tilde-range": {
    text: `⟦[@${P}, p. 3~5]⟧`,
    before: `⟦[@${P}, p. 35]⟧`,
    prefix: false,
  },
  "citation-prefix-math": {
    text: `⟦[where $x$ in @${P}, p. 109]⟧`,
    prefix: false,
  },
};

/** `one` holds one line; `indent` starts each later line of an element that has several. */
const containers = {
  paragraph: { wrap: (body) => body, indent: "" },
  "list-item": {
    wrap: (body, item) => `- first ${item} item\n- ${body}\n- last item`,
    indent: "  ",
  },
  "nested-list": {
    wrap: (body) => `1. outer\n    - ${body}\n2. last item`,
    indent: "      ",
  },
  "table-cell": {
    wrap: (body) => `| A | B |\n|---|---|\n| x | ${body} |`,
    one: true,
    pipe: "\\|",
  },
  "callout-title": { wrap: (body) => `> [!note] ${body}\n> plain`, one: true },
  "callout-body": {
    wrap: (body) => `> [!note] Title\n> ${body}`,
    indent: "> ",
  },
  "callout-table": {
    wrap: (body) =>
      `> [!note] Title\n> | A | B |\n> |---|---|\n> | x | ${body} |`,
    one: true,
    pipe: "\\|",
  },
  blockquote: { wrap: (body) => `> ${body}`, indent: "> " },
  "footnote-definition": {
    wrap: (body, _, position) =>
      `Ref[^${position}].\n\n[^${position}]: ${body}`,
    indent: "    ",
    notes: false,
  },
  heading: { wrap: (body) => `## ${body}`, one: true },
};

// Pandoc ends the cell at the block tag, so the list and the text after it hold no citation.
const cellKinds = {
  "html-list-citation": {
    text: `<ul><li>a ⟦[@${P}, p. 109]⟧</li><li>b</li></ul>`,
    prefix: false,
  },
};

const inlineTags =
  "abbr b bdi bdo big cite data dfn font i ins kbd q s samp small span strike sub sup time tt u var".split(
    " ",
  );
const tagKinds = {
  "inline-html-keys": {
    text: inlineTags
      .map((tag, i) => `<${tag}>by ⟦@${P}⟧</${tag}> ⟦[@${W}, p. ${200 + i}]⟧`)
      .join(" "),
    prefix: false,
  },
};

const widgetKinds = {
  "html-span-citation": kinds["html-span-citation"],
  "html-u-citation": moreKinds["html-u-citation"],
  "html-mark-textual": moreKinds["html-mark-textual"],
  "html-strong-citation": moreKinds["x-underline-strong-citation"],
  "html-br-keys": {
    text: `<u>@${P}<br>⟦@${W}⟧ says</u>`,
    prefix: false,
  },
  "html-two": {
    text: `<ins>⟦@${P}⟧ and ⟦[@${W}, p. 109]⟧</ins>`,
    prefix: false,
  },
  "html-nested": {
    text: `<mark>a <b>⟦@${P}⟧</b> and ⟦[see <i>also</i> @${W}, p. 109]⟧</mark>`,
    prefix: false,
  },
  "html-entity": {
    text: `<u>R&amp;D &lt; ⟦[@${P}, p.&nbsp;109]⟧</u>`,
    prefix: false,
  },
  "html-comment-key": {
    text: `<u>a <!-- @${W} --> ⟦@${P}⟧</u>`,
    prefix: false,
  },
  "html-attribute-key": {
    text: `<span title="@${W}">by ⟦@${P}⟧</span>`,
    prefix: false,
  },
  "html-escape": { text: `<u>\\@${W} and ⟦@${P}⟧</u>`, prefix: false },
  "html-code": { text: `<u>\`@${W}\` and ⟦@${P}⟧</u>`, prefix: false },
  "html-mail": { text: `<u>me@example.org and ⟦@${P}⟧</u>`, prefix: false },
  "html-url": {
    text: `<u>https://ex.org/@${W} and ⟦@${P}⟧</u>`,
    prefix: false,
  },
  "html-split": { text: `<u>by ⟦[see @${P},\np. 109]⟧ x</u>`, prefix: false },
};

const widgetNotes = {
  "inline-html-keys": tagKinds["inline-html-keys"].text,
  "html-div": `<div>by ⟦@${P}⟧ and ⟦[@${W}, p. 109]⟧</div>`,
  "html-center": `  <center>⟦[@${W}, p. 109]⟧</center>`,
  "html-details": `<details><summary>S ⟦@${P}⟧</summary>a ⟦[@${W}, p. 109]⟧</details>`,
  "html-table": `<table>\n<tr><td>a ⟦[@${W}, p. 109]⟧</td>\n<td>b ⟦@${P}⟧</td></tr>\n</table>`,
};

const cite = (n) => `⟦[@${W}, p. ${n}]⟧`;

const positions = {
  before: (x, s) => `${cite(101)}${s}${x} qbefore.`,
  after: (x, s) => `${x}${s}${cite(102)} qafter.`,
  textual: (x, s) => `qtextual ${x}${s}⟦@${W} [p. 103]⟧ says.`,
  between: (x, s) => `qbetween ${x}${s}${cite(104)}${s}${x}`,
  around: (x, s) => `qaround ${cite(105)}${s}${x}${s}${cite(106)}`,
  prefix: (x, s) => `qprefix ⟦[see${s}${x}${s}@${W}, p. 107]⟧ says.`,
  equal: (x, s) => `${x}${s}${cite(102)} qequal.`,
};

/** The note, and the range of each written citation in it. */
function strip(text) {
  const written = [];
  let note = "";
  for (const part of text.split(/(⟦[^⟧]*⟧)/)) {
    const source = part.startsWith("⟦") ? part.slice(1, -1) : null;
    if (source !== null)
      written.push({ start: note.length, end: note.length + source.length });
    note += source ?? part;
  }
  return { note, written };
}

/** The note of one kind in one container, or null when the container cannot hold it. */
function noteOf(entry, { wrap, indent, one, pipe }) {
  const {
    text,
    tight = false,
    before,
    after,
    prefix = true,
    item = text.replaceAll(/[⟦⟧]/g, "").includes("\n") ? "plain" : text,
  } = typeof entry === "string" ? { text: entry } : entry;
  if (one && text.includes("\n")) return null;
  const blocks = Object.entries(positions)
    .filter(([position]) => prefix || position !== "prefix")
    .map(([position, write]) => {
      const body = write(text, tight ? "" : " ")
        .replaceAll("\n", `\n${indent}`)
        .replaceAll("|", pipe ?? "|");
      return wrap(body, item, position);
    });
  return strip(
    `Start.\n\n${before ? `${before}\n\n` : ""}${blocks.join("\n\nNext.\n\n")}\n\nLast line.\n${after ? `\n${after}\n` : ""}`,
  );
}

const crossed = (kinds, containers) =>
  Object.entries(kinds).flatMap(([kind, entry]) =>
    Object.entries(containers).flatMap(([container, shape]) => {
      if (shape.notes === false && kind.startsWith("footnote-")) return [];
      const note = noteOf(entry, shape);
      return note ? [{ kind, container, ...note }] : [];
    }),
  );

// A list item beside the citation holds no citation of its own.
const plainItem = (kinds) =>
  Object.fromEntries(
    Object.entries(kinds).map(([kind, entry]) => [
      kind,
      entry.text?.includes("⟦") ? { ...entry, item: "plain" } : entry,
    ]),
  );

/** Each note as `{ kind, container, note, written: [{ start, end }] }`. */
export function placementCases() {
  const {
    paragraph,
    "table-cell": cell,
    "callout-body": callout,
    "list-item": list,
    "footnote-definition": footnote,
  } = containers;
  return [
    ...crossed(kinds, containers),
    ...crossed(cellKinds, { "table-cell": cell }),
    ...crossed(tagKinds, {
      paragraph,
      "table-cell": cell,
      "callout-body": callout,
      "footnote-definition": footnote,
    }),
    ...crossed(plainItem(moreKinds), {
      paragraph,
      "table-cell": cell,
      "callout-body": callout,
      "list-item": list,
    }),
    ...crossed(plainItem(knownKinds), moreContainers),
    ...crossed(widgetKinds, {
      "editor-paragraph": paragraph,
      "editor-list-item": list,
      "editor-blockquote": containers.blockquote,
      "editor-heading": containers.heading,
      "editor-footnote-definition": footnote,
    }),
    ...Object.entries(widgetNotes).map(([kind, text]) => ({
      kind,
      container: "editor-note",
      ...strip(`Start.\n\n${text}\n\nLast line.\n`),
    })),
    ...Object.entries(notes).map(([kind, text]) => ({
      kind,
      container: "note",
      ...strip(`Start.\n\n${text}\n\nLast line.\n`),
    })),
  ];
}

/** The note with the word `ZZ<index>ZZ` in place of each citation of `cited`, an index into `written`. */
export function withLabels({ note, written }, cited) {
  let text = "";
  let at = 0;
  for (const index of cited) {
    const { start, end } = written[index];
    text += `${note.slice(at, start)}ZZ${index}ZZ`;
    at = end;
  }
  return text + note.slice(at);
}
