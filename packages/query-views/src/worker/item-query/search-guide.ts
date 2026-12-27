import {
  PAPER_INSIDE,
  COMMON_WORD_SHARE,
  SHORT_WORD,
  TEXT_INSIDE,
  TEXT_START,
  UNIT_PHRASE_TOKENS,
  UNIT_PREFIX_OR_TERMS,
  UNIT_TERMS,
  UNIT_WINDOW,
} from "@zotlit/db/search/limits";
import {
  PRODUCTION_TUNING,
  SEARCH_SCHEMA,
  SNIPPET_TEXT,
} from "@zotlit/item-query";

import type { Host } from "./advice.ts";
import { HOST } from "./advice.ts";

import {
  QUERY_COMMAND,
  QUERY_VALUES_COMMAND,
} from "#worker/item-query/contract.ts";

export type SearchGuideExample = Readonly<Record<string, string>>;

const count = (value: number) => new Intl.NumberFormat("en").format(value);

function wrapped(text: string, indent: string): string {
  const lines = [""];
  for (const word of text.split(" ")) {
    const last = lines.at(-1)!;
    if (last === "") lines[lines.length - 1] = word;
    else if (indent.length + last.length + word.length < 76)
      lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  return lines.map((line) => `${indent}${line}`).join("\n");
}

const LEVELS = {
  paper: "It tests the paper.",
  annotation: "It tests the annotation.",
  "paper-or-annotation": "It tests the paper, its files and the annotation.",
} as const;

const keyLines = () =>
  SEARCH_SCHEMA.keys
    .map(({ forms, description, level, name, values }) =>
      [
        `    ${forms.join("  ")}`,
        wrapped(
          [
            description,
            LEVELS[level],
            ...(name === "color" && values
              ? [`The names: ${values.join(", ")}.`]
              : []),
          ].join(" "),
          "        ",
        ),
      ].join("\n"),
    )
    .join("\n");

const MATCH_LINES = wrapped(
  `With a word in the search, fields takes two more paths. matchCount is the number of matches of the row. matches holds the match in the record, then the first 3 other matches of the row: the matches in annotations with the best first, then the matches in child notes with the best first, then the match in the abstract. The matches by letters inside a longer word come after the others, in the same order of kinds. For one word of at most ${SHORT_WORD} letters, the matches with the whole word come first when it is in at least ${COMMON_WORD_SHARE * 100}% of the texts that match. Annotations of a paper with the same type, text, comment and position give one match in matches, and matchCount counts each of them. On Items, the matches of a paper are its record, its abstract, its child notes and the annotations of its files; on Attachments, the annotations of the file. Each match has kind (item, annotation, note or abstract), key (the Zotero key of the annotation or the note, or of the paper for its record and its abstract), field, pageLabel (for an annotation with a page label), snippet (${SNIPPET_TEXT}), and ranges (the UTF-16 offsets of the matched words in the snippet, or of the typed letters alone inside a longer word). field is the first field of the unit with a matched word, in the order title, shortTitle, creators, venue (the publication), year, comment, text, note, abstract.`,
  "  ",
);

const CITATION_LINES = wrapped(
  "cites and citedby read the citations that ZotLit found in the text of the PDFs of the library. ZotLit finds them on a computer: ZotLit Cloud and the online library have none, so there the two find no row, and a search-incomplete warning says so. They tell nothing about a paper that is not in the library. ZotLit misses some citations: about 15 of 1,000 in the reference lists of publishers. The value is the whole citation key or Zotero item key of a paper, not its title: read them with a query first. Items with the same DOI, or with a PDF of the same text, are one paper. On Items, a search with cites or citedby with no - before it gives one row for each paper: the first of its items that meets all conditions. The filter of the answer gives each item.",
  "  ",
);

function section(
  render: (example: (args: SearchGuideExample) => string) => string,
) {
  const examples: SearchGuideExample[] = [];

  function example(args: SearchGuideExample): string {
    examples.push(args);
    const parts = Object.entries(args).map(([name, value]) =>
      /^[\w:-]+$/.test(value) ? `${name}=${value}` : `${name}='${value}'`,
    );
    return [`obsidian ${QUERY_COMMAND}`, ...parts].join(" ");
  }

  return { text: render(example), examples };
}

const searchSection = (host: Host) =>
  section(
    (example) => `SEARCH

DESCRIPTION
  search takes words and conditions, and gives the rows that they match.
  The engine reads the text as you write it. Use search to find words in
  titles, creators, abstracts, annotations and child notes, and for short
  conditions on tags, creators, years, item types, collections, colors and
  citations.
  Use filter for each other question. A request can have both: each row
  then matches the search and the filter.
    ${example({ search: "visualization", fields: "title,matches,matchCount" })}
    ${example({ search: "visualization", filter: "date.year >= 2014", fields: "title,date.year" })}

WORDS
  A search unit is the item record (its title, short title, creators,
  publication and year), one annotation (its text and its comment), one
  child note (its text), or one abstract. Each word of the search must match
  in one unit. Thus a creator name and a word of an annotation in one search
  find no row: give the creator as a condition and keep the word.
    ${example({ search: "author:Ioannidis probability", fields: "title,matches" })}
  Letter case and accents do not count: muller finds Müller. Simplified and
  Traditional Chinese are the same: 数据 finds 數據. Words in double quotes are
  a phrase: the words next to each other, in this order.
    ${example({ search: '"scientific visualization"', fields: "title" })}
  -word removes each unit that holds the word, but not a unit with only a
  longer form: -figure keeps figures. A paper still matches through
  another unit without the word, such as its title or an annotation. A
  search with words needs a word with no - before it.
    ${example({ search: "visualization -definition", fields: "title" })}
  A word with a hyphen or an apostrophe finds each form: note-taking finds
  note-taking, note taking and notetaking. notetaking finds note-taking,
  but not note taking.
  Each word with no quotes and no - before it also matches the start of a
  longer word: visua finds Visual and visualization, and prospect theo
  finds prospect theory. In annotations, child notes and abstracts, a word
  needs ${TEXT_START} letters or more for this, and a word with a hyphen needs them
  in its last part.
  Such a word also matches letters inside a longer word: plasticity finds
  neuroplasticity. It needs ${PAPER_INSIDE} letters or more in the item record, and
  ${TEXT_INSIDE} or more in annotations, child notes and abstracts. A word with a
  hyphen or an apostrophe does not do this. The rows found only in this way
  come last (ORDER below).
  For the whole word only, put it in double quotes. No word matches a part
  of a longer word when the OR groups have more than ${UNIT_PREFIX_OR_TERMS} words
  together.
    ${example({ search: "visua", fields: "title,matches" })}
  A search with one word, with or without conditions, also finds the paper
  with this Zotero key and each paper whose citation key starts with the
  word, such as vaswani2017. ORDER below tells their place.
  The words and, et and al of a citation do not count: Tversky et al. 1974
  searches for Tversky and 1974. In double quotes they count.
  OR in capitals, as a word of its own, joins the two words or phrases
  beside it, and a chain a OR b OR c is one group: a unit must hold one
  term of the group. Parentheses with an OR in them hold one group. Each
  other parenthesis is a part of its word, so a pasted title gives the same
  rows. A lower-case or, and "OR" in quotes, are words. An OR with no word
  on one side is nothing.
    ${example({ search: "(definition OR defined) year:2014", fields: "title,date.year,matches" })}
  The index reads the first ${SEARCH_SCHEMA.terms} words and phrases of a search, and the
  first ${UNIT_PHRASE_TOKENS} words of a phrase. In Chinese, Japanese and Korean, each
  character is a word: 长江流域 is a phrase of 4 words.

CONDITIONS
  key:value is a condition, and - before the key excludes it. The key has
  any letter case. A value with a space is in quotes: author:"Ada Lovelace".
  A value with a hyphen needs none: tag:figure-design. An unknown key, and
  a key with no value, are words. The keys:
${keyLines()}
  type, year and color take a list with commas that means one of them:
  color:red,yellow. The same key two times: year, type and color mean one
  of them, and tag, author, collection, cites and citedby mean all of them.
  OR joins conditions of one key: tag:a OR tag:b means one of them. Write
  each other or in the filter.
    ${example({ search: 'collection:"Shared key" year:2010..', fields: "title,date.year,collections" })}
    ${example({ search: 'type:"Journal Article" visualization', fields: "title" })}
  On Attachments and Annotations, author, year, type, collection, cites and
  citedby test the paper of the row. A paper with no year has no match for
  year:, and -year: keeps it. When the paths of two collections end with
  the value, such as Thesis/Methods and Review/Methods, collection:Methods
  finds the papers of both. color finds each annotation of that color, of
  each type, not only highlights. tag:methodology on Annotations also gives
  each annotation of a file or a paper with the tag. The filter method
  tags.contains() tests only the tags of the row, by the exact name:
  tags.contains("methode") does not find the tag Méthode.
  With words, color and tag test each match: color:yellow figure gives the
  yellow annotations that hold figure, and not a paper with a yellow
  annotation in one place and figure in another. With no word on Items
  and Attachments, color with tag tests one annotation: color:blue
  tag:methodology needs a blue annotation that has the tag, or whose file
  or paper has it.
    ${example({ from: "annotations", search: "color:yellow figure", fields: "text,colorName" })}
    ${example({ from: "annotations", search: "tag:figure audiences", fields: "comment,tags" })}
  A search of conditions only reads no index of words. Its rows are those
  of the conditions, in the default order of the dataset. matches,
  matchCount and sort=relevance need a word.
    ${example({ search: "tag:visualization type:journalArticle", fields: "title,itemType" })}

CITATIONS
${CITATION_LINES}
    ${example({ search: "visualization", fields: "title,citationKey" })}

MATCHES
${MATCH_LINES}
    ${example({ from: "annotations", search: "significance OR power", fields: "text,matches,matchCount" })}${
      host.fileExport
        ? `
  In a CSV or TSV export, a matches cell has one line for each match, such
  as [annotation, comment, p. 12] and the snippet.`
        : ""
    }

ORDER
  With a word and no sort, the rows are in the order of relevance, best
  first: sort=relevance. A row with a match in its record comes first,
  then a row with a match in an annotation, then a row with a match in a
  child note, then a row with only a match in its abstract. The rows with
  only letters inside a word come after all of these, in the same order of
  the four. For a search with one word, the records come in this order: the
  paper with this Zotero key or this whole citation key, the papers with the
  whole word, the papers whose citation key starts with the word, and the
  papers with only a longer word. For one word of one or two letters, the
  last group is in the order of the last change, newest first, and the
  citation key does not count. For one word of at most ${SHORT_WORD} letters, such
  as CI, each row with the whole word in any of its texts comes before a row
  with only a longer word, when the whole word is in at least
  ${COMMON_WORD_SHARE * 100}% of the texts that match (annotations, notes and abstracts).
  sort=-relevance reverses the order. Another sort orders the rows of the
  search as it orders all rows.
    ${example({ search: "visualization", sort: "-date", fields: "title,date" })}

THE ANSWER
  The answer has search after warnings. It tells how the engine read the
  text: terms (the groups of words), conditions (each with key, value as
  typed, excluded, unknown when the value does not exist, unread when the
  paper of citedby has no PDF text, and titles of the papers that the value
  of cites or citedby names), filter (the
  Filter Expression of the conditions), annotations (with no word on Items
  and Attachments, the filter for from=annotations of the annotations that
  meet the conditions, at least one color or tag on the annotation itself
  and not only on its paper; absent with no color or tag that is not
  excluded), rest (the words), hints, and
  indexes (the state and cut of each index that the search read, and of
  the citations for cites and citedby,
  longPhrase when the index read only the first ${UNIT_PHRASE_TOKENS} words of a phrase,
  droppedTerms when it read only the first ${UNIT_TERMS} words of the search,
  and wordStartLetters, the fewest letters of a word that also matches the
  start of longer words, when a word of the search is too short to match
  each longer word that holds it: fewer than ${TEXT_INSIDE} letters, or for a word with
  a hyphen, a last part, such as ray in x-ray, of fewer than
  wordStartLetters),
  and found (for each kind of unit that the search read, item, annotation,
  note or abstract, the count of its matches on the rows that the filter
  keeps, also past the limit, and atLeast). A kind has a count only when its
  index is Ready and not updating: exact (atLeast false) when the index is
  not cut, and the true number is the count or more (atLeast true) when the
  index is cut, with no droppedTerms and no longPhrase; a kind in any other
  state, Building included, has no count.
  The request with search=<rest>, and with filter and the filter of the
  request joined with &&, gives the same rows, but for cites and citedby
  (CITATIONS above).
  In filter, author is creators.named (item.creators.named on Attachments
  and Annotations), tag is hasTag and color is hasColor (colorName on
  Annotations). With words on Items and Attachments, a tag or a color tests
  the unit that the search matched: match.tags.contains, match.colorName.
  match in the filter of a request needs a word in the search, else the
  error is match-without-search.

WARNINGS
  Read warnings before you report the rows. Never report that nothing was
  found while a search-incomplete warning is in the answer.
  search-incomplete tells that an index did not give each match:
    Cut: the index has more matches than the search read, or the search did
      not look for all the letters inside longer words, so rows can be
      missing. Add a second word, or a collection, author or tag (tag not on
      Annotations) of at most ${count(PRODUCTION_TUNING.searchSetPapers)} papers: the search then reads each
      match in them. With another condition, such as year:, the search can
      still be cut, and limit=all reads one window of the newest ${count(UNIT_WINDOW)}
      matches of each index. A search with more words, or a phrase with more
      words, than the index reads (WORDS above) is cut too. The message
      identifies the limit. Shorten the search or phrase.
    Builds: ZotLit builds the index now, and the message tells how far
      (done of total). Run the search again when the index is complete.
    Updates: the index can lack the latest changes, so a later run can find
      more.
    Citations: ZotLit has no text of the PDFs, still reads them, or has no
      text of the paper of citedby. The message tells which.
    Cannot read: ZotLit cannot read the index, and the message tells
      why. A filter still reads the library, such as
      title.icontains("memory").
  unknown-search-value tells that no Target Library has a tag, a
    collection, an author or a paper, or that Zotero does not know a type
    or a color. The condition holds for no row, and an excluded one removes no
    row. List the names as VALUES OF A KEY below tells; for a type or a
    color, expected lists the values. An author with no match is marked only
    when the answer has no row: with rows, a wrong name in an OR group is
    not marked. So check each author name with the narrowed call for
    authors in VALUES OF A KEY before you report that the library has no
    such paper.
  search-hint tells that the search reads AND and NOT as words, |, || and
    && as punctuation, and an OR with no word on one side as nothing.
    A hint may offer a correction. To require two conditions on the same
    year, type or color field, join the tests in filter with &&.

ERRORS
  invalid-search: the search is empty, each word has a - before it, a year
  is not a year, or the search has a form that it does not read: an OR
  between a word and a condition (word-or-condition), between conditions
  of two keys (two-keys) or next to a term with - (excluded-in-or),
  parentheses that hold more than one group (more-in-parentheses),
  parentheses in parentheses with an OR (nested-parentheses), or - before
  parentheses (excluded-parentheses). a OR -b is excluded-in-or, and
  a OR b -c is valid. form gives the name in parentheses, location.span
  marks the form in the search text. The hint explains the rule when
  there is no correction.
  matches-without-search and relevance-without-search: matches,
  matchCount or sort=relevance with no word in the search.

VALUES OF A KEY
  List the values of a key before you write a condition. Each call below
  gives the count of rows for each value. In a narrowed call, put a part of
  the name in place of visual or ioann. A narrowed list also gives the other
  values of the same papers, such as co-authors and other tags; the counts
  of the values that hold the part are exact.
  Tags: names with ${QUERY_VALUES_COMMAND} kind=tags match=<part>, or counts:
    ${example({ filter: 'tags.filter(value.icontains("visual")).length > 0', group: "tags[].name", fields: "[]", limit: "1" })}
  Each tag with its count${host.fileExport ? " (a large library needs output=)" : ""}:
    ${example({ group: "tags[].name", fields: "[]", limit: "1" })}
  Tags of annotations:
    ${example({ from: "annotations", group: "tags[]", fields: "[]", limit: "1" })}
  Authors, narrowed first; the full list takes some seconds in a library of
  100,000 papers${host.fileExport ? " and needs output=" : ""}:
    ${example({ filter: 'creators.filter(value.icontains("ioann")).length > 0', group: "creators[].fullName", fields: "[]", limit: "1" })}
  Item types:
    ${example({ group: "itemType", fields: "[]", limit: "1" })}
  Collections: paths with ${QUERY_VALUES_COMMAND} kind=collections
  match=<part>, or counts:
    ${example({ group: "collections[]", fields: "[]", limit: "1" })}
  Colors: the names are a closed list (CONDITIONS above). The count reads
  each annotation, so it takes some seconds in a large library:
    ${example({ from: "annotations", group: "colorName", fields: "[]", limit: "1" })}`,
  );

export const pdfPagesSection = (host: Host) =>
  section(
    (example) => `PDF PAGES

  search-in=page searches the pages of the PDFs, and gives the paper and the
  page. It works on Items and needs a word in the search. Each word must
  match on one page. Use it when a paper can say a thing that its record, its
  notes and its annotations do not:
    ${example({ search: '"large networks"', "search-in": "page", fields: "title,matches" })}
  search-in takes a comma list of the kinds of text to search: item,
  annotation, note, abstract and page. With no search-in, a search reads all
  of these but page. To search everything:
    ${example({ search: "networks", "search-in": "item,annotation,note,abstract,page", fields: "title,matches,matchCount" })}
  A phrase in double quotes also finds a page with a hyphen between two of its
  words, or in its first or last word: "indicated by" finds in-dicated by.
  When no page has the phrase in one of these forms, the search can also find:
    - for a phrase of 4 words or more, a page with a space in a word or with no
      space between two words, but only if 3 words or more in a row are as you
      write them: "effective in the treatment of" finds
      effec tive in the treatment of.
    - for a phrase with a hyphen in a word, a page with no hyphen there:
      "in-dicated by" finds indicated by.
  The first or last word can then match a part of a longer word:
  "effective in the treatment of" can find ineffective in the treatment of.
  A phrase of 2 or 3 words with no hyphen finds no such page: "indicated by"
  does not find in dicated by.
  The search checks only the best of the pages that can have such a phrase.
  search-incomplete tells that it left other pages unchecked: add a word.
  The matches in pages come after those in the other kinds. matches has the
  best pages of a paper, with the limit of MATCHES above, and matchCount
  counts each page. Add a word to find fewer pages.
  A match in a page has:
    kind       page
    key        the Zotero key of the PDF
    pageLabel  the number that the paper prints on the page. Cite it. It is
               absent when ZotLit knows none.
    pdfPage    the place of the page in the file, where the first page is 1
    link       the passage in the PDF${host.plugin ? ". It goes after the URL of the file" : ""}.
    quality    only on a page with wrong characters: broken-cmap. A font of
               the PDF gives them, so the snippet can be wrong and a search
               can miss words of the page. OCR on the file can help: tell the
               researcher.
    snippet and ranges, as in each match
  To read the page around the match${host.plugin ? ", and to get the URL of the file" : ""}:
    obsidian zotlit:read key=<key> pdf-pages=<pdfPage>
  When the indexedKey of the row ends with g and a group ID, add the same
  ending to key.${
    host.plugin
      ? ` attachment.url of that answer and the link of the match, with
  nothing between them, are a link that opens ZotLit Reader at the passage.
  Give it a label, as LINK A QUOTE TO ITS PASSAGE in the topic read tells.
  Before you report that no PDF says a thing: ZotLit finds only the pages of
  PDFs that it read. search-incomplete tells that it still reads, or that the
  reading of PDFs is off in this vault. No warning tells that a PDF is a scan
  or is not on this computer: zotlit:read with the key of the paper that you
  expect tells this.`
      : `
  Before you report that no PDF says a thing: ZotLit finds only the pages of
  PDFs whose text is in ZotLit Cloud. search-incomplete tells that the index
  of the pages is not complete, or that the sync of PDF text is off. No
  warning tells that a PDF is a scan, or that ZotLit Cloud has no text of it:
  zotlit:read with the key of the paper that you expect tells this.`
  }`,
  );

export const SEARCH_GUIDE_EXAMPLES: readonly SearchGuideExample[] =
  searchSection(HOST.plugin).examples;

export const searchGuide = (host: Host) => ({
  section: `${searchSection(host).text}\n\n${pdfPagesSection(host).text}`,
  limit: `
  A search in a small set of papers (Cut in topic=search) reads each match.
  Another search reads a window of the newest matches of each index. With a
  positive limit, it reads more windows while the rows do not pass the
  limit. With group, these are the rows of all groups together, so a group
  can have fewer rows than the limit when an index says cut. With
  limit=all, it reads one window, and search.indexes[].cut is true for an
  index that has more matches, or in which the search did not look for all
  the letters inside longer words.`,
  group: ", and with a search each match of its\n  window",
  exportMatches: ` matches gives one line for each match in its cell, such as
  [annotation, comment, p. 12] and the snippet; the ranges stay in JSON.`,
});
