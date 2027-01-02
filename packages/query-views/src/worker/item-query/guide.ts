import type { Effect } from "effect";
import { Schema } from "effect";

import {
  ANNOTATIONS,
  ATTACHMENTS,
  ITEMS,
  LITERAL_BYTES,
  MAX_SEARCH_TEXT_LENGTH,
  REGEXP_PROGRAM_LIMIT,
} from "@zotlit/item-query";
import type { CliInput } from "@zotlit/obsidian-kit/worker/cli-input.ts";
import {
  cliLiterals,
  cliMap,
  cliParams,
  decodeCliParams,
} from "@zotlit/obsidian-kit/worker/cli-params.ts";
import type { CliRejection } from "@zotlit/obsidian-kit/worker/cli-params.ts";

import type { Host, HostName } from "./advice.ts";
import { HOST, supportsArgument } from "./advice.ts";
import {
  annotationSections,
  ANNOTATION_GUIDE_EXAMPLES,
} from "./annotation-guide.ts";
import { queryFlags } from "./flags.ts";
import { ENGINE_CODES, WARNING_CODES, REPORT_ORDER } from "./render.ts";
import { searchGuide } from "./search-guide.ts";
import { SEARCH_WARNING_HINTS } from "./search-warnings.ts";

import {
  DEFAULT_CLI_LIMIT,
  DIAGNOSTIC_HINTS,
  INLINE_MAX_BYTES,
  LOCAL_QUERY_TIME_LIMIT_MS,
  QUERY_CANCEL_COMMAND,
  QUERY_COMMAND,
  QUERY_GUIDE_COMMAND,
  QUERY_SCHEMA_COMMAND,
  QUERY_VALUES_COMMAND,
  QUERY_ID_FORM,
  RESULT_TOO_LARGE_HINTS,
  queryCancelledText,
} from "#worker/item-query/contract.ts";
import { PDF_READ_COMMAND, PDF_READ_HINTS } from "#worker/pdf-read/contract.ts";
import { PDF_READ_SYNOPSIS, pdfReadSection } from "#worker/pdf-read/guide.ts";

export type GuideExample = Readonly<Record<string, string>>;

const examples: GuideExample[] = [];
const filters: string[] = [];

export const GUIDE_EXAMPLES: readonly GuideExample[] = examples;
export const GUIDE_FILTERS: readonly string[] = filters;

function example(args: GuideExample): string {
  examples.push(args);
  return commandExample(args);
}

function cloudExample(args: GuideExample) {
  return commandExample({ from: "items", ...args });
}

function commandExample(args: GuideExample) {
  const parts = Object.entries(args).map(([name, value]) =>
    /^[\w:-]+$/.test(value) ? `${name}=${value}` : `${name}='${value}'`,
  );
  return [`obsidian ${QUERY_COMMAND}`, ...parts].join(" ");
}

function listOf(names: readonly string[]): string {
  return new Intl.ListFormat("en", { type: "conjunction" }).format(names);
}

const ITEM_DEFAULT_FIELD_LIST = listOf(ITEMS.defaultFields);
const ITEM_DEFAULT_SORT_TEXT = listOf(
  ITEMS.defaultSort.map(
    ({ field, direction }) =>
      `${field} ${direction === "desc" ? "descending" : "ascending"}`,
  ),
);

function querySynopsis(mode: HostName): string {
  const lines = [`obsidian ${QUERY_COMMAND}`];
  for (const [name, flag] of Object.entries(queryFlags)) {
    if (!supportsArgument(mode, name)) continue;
    const parameter = `[${name}=${flag.value}]`;
    const last = lines.at(-1)!;
    if (last.length + parameter.length < 72) {
      lines[lines.length - 1] = `${last} ${parameter}`;
    } else {
      lines.push(`  ${parameter}`);
    }
  }
  return lines.join("\n  ");
}

function codeList(entries: readonly (readonly [string, string])[]): string {
  return entries
    .map(([code, hint]) => {
      const lines = [""];
      for (const word of `${code}: ${hint}`.split(" ")) {
        const last = lines.at(-1)!;
        if (last.length + word.length < 72) {
          lines[lines.length - 1] = last === "" ? word : `${last} ${word}`;
        } else {
          lines.push(word);
        }
      }
      return lines.join("\n    ");
    })
    .join("\n  ");
}

const { "output-error": outputError, ...sharedHints } = DIAGNOSTIC_HINTS;

const sharedCodes = { ...sharedHints, ...ENGINE_CODES, ...WARNING_CODES };
const QUERY_CODES = {
  plugin: { ...sharedCodes, "output-error": outputError },
  cloud: {
    ...sharedCodes,
    "internal-error": "The replica could not complete the request.",
    "query-id-in-use": "Another read is using this id.",
    "export-unavailable": "The replica accepts inline results only.",
    "no-library-available": "My Library is unavailable.",
    "database-error": "The library copy could not be read.",
    "source-unavailable": "The cloud copy is not ready.",
    "result-too-large": HOST.cloud.largeResult,
  },
};

function diagnosticCodes(mode: HostName): string {
  return codeList([
    ...Object.entries(QUERY_CODES[mode]),
    ...Object.entries(RESULT_TOO_LARGE_HINTS).map(
      ([command, hint]) => [`result-too-large from ${command}`, hint] as const,
    ),
  ]);
}

function filter(expression: string): string {
  filters.push(expression);
  return expression;
}

const filterSection = (
  host: Host,
  example: typeof commandExample,
  filter: (value: string) => string,
) => `FILTER EXPRESSIONS

DESCRIPTION
  filter selects rows from the Query Dataset: a row matches when the
  expression is true. Omit filter to match every row in that dataset.
  Join conditions with &&, ||, and !. Group them with parentheses.
  Write text in double quotes. Names are case-sensitive. Examples in this
  section start from Items; the Annotation examples follow at the end.

FIELDS
  A bare name is a built-in field. In the downloaded schema catalog,
  datasets.<name>.fields[].filter gives the type a filter reads. Item examples:
    ${filter('itemType == "book"')}
    ${filter('title.startsWith("The")')}
  key is the Zotero Key of the Item inside its Library. Two Libraries can
  hold the same key; the Indexed Key of a row names one Item:
    ${filter('key == "ABCD2345"')}
  Select one Indexed Key, or a list of Indexed Keys, on any Query Dataset.
  On Attachments and Annotations, item.indexedKey selects the parent Item.
  The same equality and list forms apply to these parent paths:
    ${example({ filter: 'indexedKey == "ART2FULL"' })}
    ${example({ filter: '["ART2FULL", "BK2MNTH2"].contains(indexedKey)', library: "personal" })}
  An Indexed Key without a suffix names My Library. A g<groupID> suffix names
  that group. key == "ART2FULL" matches that bare Zotero key in each Target
  Library; indexedKey == "ART2FULL" matches My Library only.
  A key outside the Target Libraries gives a Query Warning with its key,
  Library selector, and the library value that includes it. The query reads
  only the Target Libraries, even when another filter branch matches.
  Check warnings before you report an empty result.
${
  host.context
    ? `  this.item is the Item that this-item=<Indexed Key> binds, the Query
  Context of the query; this.item.indexedKey is its Indexed Key. On
  Attachments and Annotations, item == this.item selects its records:
    ${example({ filter: "indexedKey == this.item.indexedKey", "this-item": "ART2FULL" })}
  this.attachment works the same with this-attachment=<Indexed Key>. A filter
  that reads this when nothing is bound fails with unbound-context.
`
    : ``
}  attachments is a Relation List of Attachment records. An empty list is
  falsy, so !attachments and attachments.isEmpty() find papers with no file:
    ${filter("!attachments")}
  Each element has its dataset's fields. value and index refer to the element
  and its position from 0 in the current list method. Nested methods bind
  their own value and index.${
    host.plugin
      ? ` Papers with no usable PDF on this machine:
    ${filter('attachments.filter(value.contentType == "application/pdf" && value.exists).isEmpty()')}
`
      : `
`
  }  Papers in a Collection with no highlight yet:
    ${filter(`collections.within("${host.plugin ? "Shared key" : "Trial"}") && annotations.filter(value.type == "highlight").isEmpty()`)}
  Papers with more than one PDF:
    ${filter('attachments.filter(value.contentType == "application/pdf").length > 1')}
  Papers with a yellow mark on any file:
    ${filter('attachments.filter(value.annotations.filter(value.color == "#ffd400").length > 0).length > 0')}

TEXT
  ==, !=, contains, startsWith, and endsWith match exactly: case and accents
  count. icontains() ignores letter case and accents, as each search of
  ZotLit does, so muller finds Müller and lodz finds Łódź. It also takes
  Simplified and Traditional Chinese as the same, so 数据 finds 數據:
    ${filter('title.icontains("climate")')}
  fold() gives the text as icontains() compares it, in lower case, with no
  accents and with one form of each Chinese character. Fold both sides for
  another comparison:
    ${filter('title.fold().startsWith("École".fold())')}
  Values of different types are never equal: 1 == "1" is false.

TEXT HELPERS
  trim(), title(), reverse(), slice(start, end?), repeat(count),
  replace(pattern, replacement), and split(separator, n?) work on text as
  in Obsidian Bases. replace replaces every occurrence of the text pattern;
  split gives the parts as a list. toFixed(precision) writes a number as
  text with that many decimals. isTruthy() is true when a value selects
  the row. list(value) wraps a value that is one text on some rows and a
  list on others, so it is a list everywhere:
    ${filter('title.trim().split(":")[0] == "Climate"')}
    ${filter('title.title().startsWith("The ")')}
    ${filter('number(volume).toFixed(1) == "12.0"')}
    ${filter("publisher.isTruthy()")}
    ${filter(host.plugin ? 'list(custom["review.status"]).contains("done")' : 'list(publisher).contains("Nature")')}

REGULAR EXPRESSIONS
  Write a regular expression as /pattern/flags, with JavaScript syntax
  and the flags i (ignore case), g (every occurrence), m, s, u, y, and d.
  matches(text) is true when the pattern matches the text. replace and
  split take a regular expression in place of a text pattern: replace
  changes the first occurrence, or every occurrence with the g flag, and
  $1 names a group. The query fails at the literal when the pattern is
  invalid.
    ${filter("/^the /i.matches(title)")}
    ${filter('title.replace(/\\s+/g, " ") == "Lab Report"')}
    ${filter('title.replace(/(\\w+), (\\w+)/, "$2 $1").startsWith("Ada")')}
    ${filter('title.split(/[:—]/, 2)[0].trim() == "Climate"')}
  Each search of a regular expression takes time linear in its text, and
  gives the results of JavaScript. split and a replace with the g flag
  search once for each match, and each search can read the rest of the
  text, so their time can grow with the square of the text. The time
  limit (see TIME LIMIT) stops such a call too. The query fails with
  the code unsupported-regexp at the literal of a pattern that:
    has the v flag;
    holds a backreference (\\1 or \\k<name>) or a lookahead ((?=...) or (?!...));
    holds a capture group inside a lookbehind;
    repeats a part more than 1,000 times, or repeats a part that can match
      empty text, such as (a*)* or (a?)?b;
    has a repetition that can leave out its capture group, such as (?:(a)|b)+;
    has \\b or \\B with the i and u flags, or \\W with the i and u flags after
      a group that turns off the i flag;
    names a surrogate or a character from U+E000 to U+E7FF without the u flag;
    has the m flag and tells \\n, \\r, U+2028, and U+2029 apart;
    compiles to more than ${REGEXP_PROGRAM_LIMIT} instructions, such as [a-z]{1,300}.
  The message names the rule. Write the pattern without that part, or test
  the text with contains, startsWith, or endsWith.

MEMORY LIMIT
  A query stops with query-memory-limit when one list or text value
  exceeds the memory limit. Shorten long lists before mapping, flattening
  or joining them, or split a shorter piece of text.

TIME LIMIT
  A query stops with the code query-time-limit and gives no rows when it
  does not end in time: after ${LOCAL_QUERY_TIME_LIMIT_MS / 1000} s in Obsidian, on a computer or
  a phone, and after 20 s in ZotLit Cloud. ZotLit Cloud can stop a query
  earlier when it does much work on the values of its Items, such as
  split, replace, or sort() on long texts or lists. The work depends on
  how much text each function reads and writes. For example, changing
  case can take more work when one letter becomes several characters.
  Narrow the query and run it again: add a condition that fewer Items
  meet, such as a tag, a Collection, or a year; read one Library; or ask
  for fewer rows with limit. A condition on the annotations or the
  attachments of each Item reads the most: in ZotLit Cloud it can take
  more than 20 s on a Library of 100,000 Items.
  Three rules keep each step of a query short:
    A text, regular expression pattern or list written in the query can
    use up to ${LITERAL_BYTES} UTF-8 bytes per argument. This includes a list or
    text before a method and counts the names in named() together.
    A longer literal fails with invalid-filter. Library fields can be longer.
    contains, icontains, containsAny, containsAll, named, and replace and
    split with a text pattern search for a text of at most
    ${MAX_SEARCH_TEXT_LENGTH} UTF-16 code units, counted after fold for icontains and
    named. A longer literal fails the query with the code
    wrong-argument-type; a longer text that the query makes is an error.
    fold() and each comparison that ignores letter case and accents or
    puts texts in order (<, <=, >, >=, sort()) read a run of more than 30
    combining marks, such as accents, with U+034F after each 30 marks.
    fold() removes the accents U+0300 to U+036F, and gives U+034F after
    each 30 marks of a run that it keeps, such as Hebrew accents. No
    written language has such a run.

TAGS, COLLECTIONS, AND CREATORS
  tags, collections, and creators are lists of text.
  ${
    host.plugin
      ? "List the paths with zotlit:query-values kind=collections before you write a Collection filter."
      : `Run \`zotlit:query-values kind=collections\` once per selected Library.
  Use the exact paths from the results in place of the sample path below.`
  }
    ${filter('tags.contains("to-read")')}
    ${filter('tags.containsAny("to-read", "cited")')}
  A Collection is its full path from the top-level Collection of its
  Library, joined by /. A path matches in each Library that has it.
  within matches that Collection and every Collection below it:
    ${filter(host.plugin ? 'collections.contains("Thesis/Methods")' : 'collections.contains("Trial")')}
    ${filter(host.plugin ? 'collections.within("Thesis")' : 'collections.within("Trial")')}
  A Creator is the full name, given name first:
    ${filter('creators.contains("Ada Lovelace")')}

FIRST AUTHOR
  firstAuthor is the first author of an Item, as a ZotLit template shows it:
  the first creator of the item type's primary role (author for an article,
  director for a film), else the first editor, director, or contributor.
  creators[0] is the first creator of any role, such as an editor. Read the
  members family, given, literal, fullName, and role. firstAuthor is null
  for an Item without such a creator. On Attachments and Annotations, use
  item.firstAuthor.
    ${filter('firstAuthor.family == "Lovelace"')}
    ${filter('firstAuthor.role == "editor"')}

CITING PAPERS
  citingPaperCount is the number of papers that cite the paper of an Item. It
  counts the papers of ${host.plugin ? "the Library scope setting" : "My Library"}, and the library
  argument does not change it. ZotLit finds the citations in the text of the PDFs,
  so it is not the citation count of a publisher or of a citation index. It
  is null when ZotLit found no citation, and it is a Sortable Field:
  sort=-citingPaperCount puts the papers that the library cites most first.
  Items with the same DOI are one paper and have the same number. ZotLit Cloud
  and the online library have no text of the PDFs, so there the field is null
  and the answer has the warning search-incomplete. The same warning tells that ZotLit still reads PDFs.
  search=cites:KEY on Items with no library argument gives the papers that
  the number counts.

LIST HELPERS
  sort() orders a list: numbers by value, text in the order a sort on a
  text field uses, dates by their start, and null last; unique() keeps
  the first of equal elements; reverse() turns the list around;
  slice(start, end) takes a part, and a negative index counts from the
  end; join(separator) writes the elements as one text, a null element as
  empty text; flat() opens one level of nested lists. Each one gives a new
  list and leaves the field as it is.
    ${filter('tags.sort()[0] == "to-read"')}
    ${filter("creators.unique().length == 1")}
    ${filter('tags.slice(0, 2).contains("methods")')}
    ${filter('creators.join("; ").contains("Lovelace; ")')}
    ${filter('[tags, collections].flat().contains("to-read")')}

ELEMENT EXPRESSIONS
  filter(expression), map(expression), and reduce(expression, initial)
  run an expression once for each element of a list. Inside it, value is
  the element, index is its position from 0, and in reduce acc is the
  running result, which starts at initial. filter keeps the elements for
  which the expression is true; map gives the list of results; reduce
  gives the final acc. Outside the expression, value, index, and acc are
  custom fields with those names. The downloaded catalog's methods[].scope
  lists the names.
    ${filter('creators.filter(value.contains("Lovelace")).length > 0')}
    ${filter('tags.map(value.lower()).contains("to-read")')}
    ${filter("tags.reduce(acc + value.length, 0) > 20")}
    ${filter('creators.filter(index == 0).contains("Ada Lovelace")')}
    ${filter("[tags, collections].map(value.length).reduce(acc + value, 0) > 2")}

DATES
  date and the other Zotero date fields are calendar dates at the precision
  the Item gives: a year, a month, or a day. The dateAdded and dateModified
  fields of all three Query Datasets are timestamps. Item accessDate is a
  timestamp, or a day when Zotero stores only a day; another stored accessDate
  is null. Calendar days follow the time zone of ${host.plugin ? "this computer" : "the server"}.
    ${filter("date.year >= 2020")}
    ${filter('date == date("2020")')}
    ${filter('dateAdded >= today() - duration("7 days")')}
  A year-only date equals every day of that year.

CUSTOM FIELDS
  Read a custom field as custom["<exact name>"]. The schema command's
  customFields list names each one; its path is ready to use. A custom field
  whose bareName is true
  also has a short form: its name alone. A bare name always means the
  built-in field when one has that name.

ERRORS AND EMPTY VALUES
  Invalid syntax, unknown names, wrong argument counts or types, and
  arithmetic on types that the operator never takes, such as title * 2,
  fail the query, also inside an if branch. Read diagnostic.report for the marked text
  and recovery action; suggestions gives available corrections.
  A comparison of incompatible types can produce a warning on a successful
  query. Read warnings before you report an empty result. A warning describes
  the marked comparison, which can be part of a larger filter. Equality
  warnings require proof that the operands cannot both be null; ordering
  different types is never true. A filter without warnings can still match no rows.
  A value that is missing for one row is null for that row, and so is an
  empty text given to number(), date(), or duration(). A value that one row
  cannot compute is an error: a text that is not empty and that number(),
  date(), or duration() cannot read, an ordering of two different types, a
  result that is not a finite number, or an argument out of range. An error passes
  through each operator, method, and function; isType("error") is true for
  it. null and an error are false in a filter, so !x is true when x is null
  or an error, and an error equals no value. This selects the Items from
  2000 on and the Items without a year:
    ${filter("!(date.year < 2000)")}
  This selects the Items whose volume is not a number:
    ${filter('number(volume).isType("error")')}

SEE ALSO
  The downloaded catalog's functions, methods, and properties list every
  call with a one-sentence description and its parameters. Read guide
  topic=schema to obtain the catalog.`;

const fieldsSection = (
  host: Host,
  example: typeof commandExample,
) => `FIELDS AND PROJECTION PATHS

DESCRIPTION
  Every dataset projects indexedKey and key. key is the bare Zotero Key;
  indexedKey adds g<groupID> for a group Library. Parent records and Relation
  List elements expose both paths, such as item.key and attachments[].indexedKey.
  Attachment fileType is pdf, epub, web, or other. web includes snapshots and
  links to web pages, whatever their contentType. Missing contentType is other
  unless the Attachment is a link to a web page. Use attachments[].fileType
  on Items and attachment.fileType on Annotations.
  The library path is personal for My Library or group:<groupID> for a group.
  fields is a comma list or JSON array of Projection Paths: the values each
  row returns. Examples start from Items unless they include from.
  Commas split only outside single or double quotes and [...] brackets.
  Empty elements and trailing commas are request errors.
  Each Query Dataset has its own default fields. For Items, they are
  ${ITEM_DEFAULT_FIELD_LIST}. topic=datasets lists the Attachment and Annotation
  defaults.
  Use fields='[]' to return only the Indexed Keys.
    ${example({ fields: "[]", limit: "all" })}

PATHS
  A path selects a field or a value inside it, as in a ZotLit template:
  date.year, creators[0].fullName, tags[1]. Each entry of
  the downloaded catalog's fields with projection true is a path.
  A numeric list path shows index 0;
  any index works.
    ${example({ fields: "title,date.year,creators[0].fullName,tags,attachments" })}
  Use creators[].fullName to read one property of every element in a Relation
  List. The result keeps source order, with null for each missing value.
    ${example({ fields: "creators[].fullName" })}
  Use [] at each Relation List to reach fields of its records. Nested lists
  keep their structure. A missing value stays null in its original position:
    ${example({ fields: "title,attachments[].path,annotations[].text,attachments[].annotations[].text" })}
  A list's length is available in projection:
    ${example({ fields: "title,annotations.length" })}
    ${example({ from: "attachments", fields: "title,annotations.length" })}
  Projecting a complete record returns its dataset's fixed summary:
  Item: indexedKey, title, citationKey.
  Attachment: indexedKey, title, contentType, linkMode, path, exists.
  Annotation: indexedKey, type, text, comment, pageLabel, pageIndex.
  The rule applies to attachments and annotations lists, and to the single
  parent records item and attachment:
    ${example({ fields: "title,attachments,annotations" })}
    ${example({ from: "annotations", fields: "item,attachment" })}
  A custom field is the path custom["<exact name>"]; copy it from
  customFields[].path in the schema command's response. On Attachments and
  Annotations, prefix an Item custom path with item.; each dataset's
  customPrefix reports the required prefix.

VALUES
  Each row has every requested path. A missing value is null; an empty list
  is []. Timestamps and dates are ISO 8601 text, such as
  2024-06-01T10:00:00Z, 2020-03-15, or 2019-11.

FORMULAS
  formulas takes a JSON object: each key is a Formula name, each value a
  Filter Expression. Read a Formula as formula.<name> in fields; each row
  then has its value under that path. The filter and another Formula read it
  with the same name. Formulas have no comma-list form.
    ${example({ formulas: '{"year":"date.year","authors":"creators.length"}', fields: "title,formula.year,formula.authors", limit: "5" })}
    ${example({ formulas: '{"year":"date.year","next":"formula.year + 1"}', filter: "formula.year >= 2020", fields: "title,formula.next" })}
  A Formula name has letters, digits, and _, with a letter or _ first, and
  letter case counts. formula is a reserved first path segment in every
  dataset; a custom field named formula is custom["formula"].
${
  host.context
    ? `  A Formula reads the fields of the selected dataset, the other Formulas,
  and this.item and this.attachment when the query binds them. It gives a
`
    : `  A Formula reads fields of the selected dataset and other Formulas. It gives a
`
}  boolean, a number, a string, a list, or a date; a date has the shape of
  the date field, and a timestamp is ISO 8601 text. A missing value is
  null. A value that one row cannot compute is an error object, such as
  {"kind":"error","code":"unparseable-text","message":"..."}; match on
  code and show message. The catalog's formulas.error lists the codes.
  A Formula that fields, the filter, and the other Formulas never read is
  not computed; the answer then has the warning unused-formula. A mistake in
  a Formula fails the query: location.argument is formulas and location.path
  is the Formula name. invalid-formula-name, invalid-formula-result (a
  duration, a regular expression, or a record), unknown-formula
  (formula.<name> without that name in formulas), and formula-cycle
  (Formulas that read each other, such as a reads b and b reads a) are the
  Formula codes. The catalog's formulas entry
  lists the name form, the result types, and these codes.`;

const sortSection = (
  host: Host,
  example: typeof commandExample,
) => `SORT AND LIMIT

SORT
  sort takes a comma list: -field is descending, +field or field is ascending.
  A JSON array of {"field","direction"} objects is also accepted. The first
  entry orders first. A Sortable Field has sort true in the selected dataset's
  catalog fields. Relation Lists and values derived from them are not sortable,
  except firstAuthor, which sorts by family name, then given name.
    ${example({ fields: "title,firstAuthor.fullName", sort: "firstAuthor" })}
  This Item example sorts by date descending, then title ascending:
    ${example({ sort: "-date,title" })}
  Each Query Dataset has its own default sort. For Items, it is
  ${ITEM_DEFAULT_SORT_TEXT}. topic=datasets lists the Attachment and Annotation
  defaults.
  indexedKey and key are Sortable Fields in every dataset. Parent keys are
  sortable as item.indexedKey, item.key, attachment.indexedKey, and attachment.key
  where that parent exists. Attachment fileType is also sortable. Annotations
  sort by each Sortable Field of Attachment Query through attachment, such as
  attachment.title or attachment.dateAdded.
  Indexed Keys compare as text: the same key sorts in personal, g10, g9 order.
    ${example({ fields: "indexedKey,key", sort: "indexedKey" })}
  Rows without a value come last in both directions. The Indexed Key orders
  rows that tie on every entry, also rows from two Libraries.

ORDER OF TEXT
  Text sorts in one alphabetical order on every computer. Digits come before
  letters and compare digit by digit, so 10 comes before 9. Case and accents
  only break ties: eclair comes before Éclair, and both come before Zebra.

ORDER OF DATES
  An Item bibliographic date sorts as its first possible day: 2020 sorts as
  1 January 2020. A date without a year comes last. Timestamps sort by time;
  a day sorts from its start in the time zone of ${host.plugin ? "this computer" : "the server"}.

LIMIT
  limit is the most rows to return: a positive integer, or all for every
  match. The default is ${DEFAULT_CLI_LIMIT}. truncated is true when more rows match.
  Rows from all Target Libraries are sorted and limited together.`;

const sortExample = (host: Host, example: typeof commandExample) => `
    ${example({ sort: "title", limit: host.fileExport ? "all" : "10" })}`;

const fileExports = (exportMatches: string) => `FILE EXPORTS
  Inline responses contain at most ${INLINE_MAX_BYTES} UTF-8 bytes. For a large
  result, add output=<absolute-path> with a new filename in an existing
  directory. The file contains the complete JSON envelope described above.
  The CLI returns the same metadata with file instead of rows:
  file.path is the absolute path, file.bytes is the UTF-8 byte count, and
  file.format is json. Read that file to get the Query Rows or groups.
  The export becomes available when the complete file is written. An existing
  file is kept intact. Cancellation removes the unpublished file.
  Example: add output=/absolute/path/items.json to a limit=all query.
  An export works with each Zotero source: the same command writes the
  export from the local Zotero database and from the Zotero online library,
  and identity.source in the CLI answer names the source. A device that
  cannot write files answers export-unavailable; DIAGNOSTICS below gives
  its recovery action.
  For a spreadsheet, add format=csv or format=tsv beside output. The file
  then holds one line for each row in place of the JSON envelope: a header
  line, then group (when the query groups), indexedKey, and each field in
  the order of fields. A row in two groups is a line in each. Each value is
  text: a list joins its entries with ", ", a creator is their name, a date
  is its text.${exportMatches} A
  cell with a line break is in quotes, so a reader of CSV or TSV reads one
  record for each row. Names stay as the query gives them: the header holds
  the Projection Paths, and an item type is its Zotero name, such as
  journalArticle. CSV starts with a UTF-8 byte order mark and ends each line
  with CRLF; TSV has no byte order mark and ends each line with LF.
  file.format names the format. The CLI answer itself is always JSON, so csv
  and tsv need output. Read JSON for the structured values.
  Example: add format=csv output=/absolute/path/items.csv to a limit=all query.`;

const resultsSection = (
  mode: HostName,
  exportMatches: string,
) => `RESULTS AND DIAGNOSTICS

ENVELOPE
  diagnostic.hint repeats the last line of diagnostic.report.
  ${HOST[mode].cancellation ? "Query, schema, and cancel" : "Query and schema"} answers are JSON with contractVersion, command,
  and ok. The guide prints text.
${
  HOST[mode].plugin
    ? `  On success, the query answer has identity (the vault and the Zotero
  source), libraries, request (the query after defaults), returnedCount,
  truncated, warnings, and rows or groups. identity.source names the source:
  kind "file" with id and databasePath for the local Zotero database (id is
  null while ZotLit still reads a database that the Zotero preferences no
  longer name; databasePath is null when ZotLit does not know the path of
  the database it reads), or kind "web-api" with id, userID, and username
  for the Zotero online library; its id is web-api:<userID>, or
  web-api:unsynced before the first sync. Each row is
`
    : `  A successful answer has identity, libraries, request, returnedCount,
  truncated, warnings, and rows or groups. Each row is
`
}  {"indexedKey","values"}; values has one entry for each path in
  request.fields. Attachment Rows also have itemIndexedKey. Annotation Rows
  also have attachmentIndexedKey and itemIndexedKey. A standalone attachment
  and its annotations have no itemIndexedKey.
  A grouped response has totalCount and groups in place of rows. Each group
  has value, count, and rows. count and totalCount are before the per-group
  limit. totalCount is the number of matched records. returnedCount is the
  number of row entries returned across all groups; a record in two groups
  counts twice.
  warnings is an array of diagnostics, empty when there are no warnings.
  Read warnings before you report an empty result.${HOST[mode].fileExport ? " File receipts include it too." : ""}
  unknown-collection means a literal Collection path was not found in any
  Target Library. Check its suggestions and list exact paths with
  ${
    HOST[mode].plugin
      ? "zotlit:query-values kind=collections using the same library selection."
      : `\`zotlit:query-values kind=collections\` once per selected Library.
  Each call takes one Library selector. For all Libraries, one call with
  \`zotlit:query-values kind=collections library=all\` covers them all.`
  }
  libraries lists each Library the query read, My Library first and then
  the groups by group ID. Each entry is {"type":"personal"} or
  {"type":"group","groupID","name"}. request.library has the same
  Libraries in the form of the library argument. request.from always names
  the effective dataset.
  An Indexed Key from a group Library ends with g and the group ID.

${
  HOST[mode].fileExport
    ? fileExports(exportMatches)
    : `INLINE RESULTS
  The response can contain up to ${INLINE_MAX_BYTES} UTF-8 bytes.`
}

DIAGNOSTICS
  Read diagnostic.report first on failure, or each warnings entry's report
  on success. Each report starts with ${REPORT_ORDER[0]} and ends with ${REPORT_ORDER[1]}.
  Other lines can show a quoted excerpt, a caret or further errors.
  A hint gives a checked correction or explains why none is available.
  On failure, ok is false and diagnostic describes the error. Warnings use
  the same fields and leave ok true:
    code identifies the kind of diagnostic.
    message summarizes the problem. Check hint before changing the query.
    severity is error on failure and warning for a Query Warning.
    excerpt contains before, at, and after; at is the exact marked text.
      The caret aligns with the JSON-escaped excerpt in the pretty JSON envelope.
    found is the received value or type, or an empty string when unavailable.
    expected lists allowed forms, or an empty array when unavailable.
    suggestions lists candidate names or corrected arguments, or an empty array.
      Use the report to distinguish candidates from a complete correction.
    location.argument names the argument. index is the position in fields or sort.
      span gives filter character offsets from (inclusive) to to (exclusive),
      measured in UTF-16. path identifies a JSON position, such as sort[0].direction.
    details carries additional context, such as the rejected parameter name.
    form names the kind of a form of the search text that the search does
      not read (topic=search).
  Operational failures have two report lines, message and hint, and no excerpt.
  The list gives each code and its meaning or default recovery action.
  A diagnostic can give a more specific action.
  ${diagnosticCodes(mode)}
  For more about these search warnings, read topic=search.`;

const CANCEL_SECTION = `CANCEL A RUNNING QUERY

NAME THE QUERY
  Give a query an id when you start it; a second CLI call can then stop it.
  An id has ${QUERY_ID_FORM}, and names one
  running query in this vault:
    ${example({ id: "export-1", limit: "all", fields: "[]" })}
  A second query with the id of a running query fails with
  query-id-in-use; the running query continues. The id is free again when
  its query finishes, fails, or is cancelled.
  Without id, a query runs as before, and only a plugin unload stops it.

CANCEL
  From a second terminal, while the query runs:
    obsidian ${QUERY_CANCEL_COMMAND} id=export-1
  The answer is JSON with contractVersion, command, ok, id, and
  cancelRequested. cancelRequested is true when a query with this id was
  running: it stops within a moment. The cancelled call prints this text in
  place of JSON, and leaves no file at its output path:
    Error: ${queryCancelledText("export-1")}
  Queries with other ids, and queries in other vaults, continue.

QUERY ALREADY FINISHED
  cancelRequested is false when no query with this id runs in this vault:
  the query already finished, or the id was never used. This is not an
  error, and nothing changes. A query that finishes its result while the
  cancel arrives can still return it; read the answer of that call.`;

const SCHEMA_SECTION = `SCHEMA DOWNLOAD AND SOURCE FIELDS

PUBLISHED CATALOG
  ${QUERY_SCHEMA_COMMAND} returns identity, schema, customFields, and
  defaults. schema.url downloads the static catalog for this plugin version;
  schema.fileName gives a versioned local filename. The catalog contains
  fields, functions, methods, properties, and types. customFields and defaults
  belong to the live response, including the source-specific custom paths.

CHOOSE THE CATALOG SOURCE
  An unpublished development version has no Resource Release. For a .dev
  build, use the matching source checkout: run
  pnpm exec turbo run @zotlit/item-query#generate:schema and read
  packages/item-query/generated/query.schema.json. For a released version,
  download schema.url once, using the steps below.

INSPECT LOCALLY
  Save the small live response:
    obsidian vault=<vault> ${QUERY_SCHEMA_COMMAND} > query-source.json
    jq '{ok, identity, diagnostic}' query-source.json
  Continue when ok is true and identity names the intended source:
    curl --fail --location "$(jq -r '.schema.url' query-source.json)" --output "$(jq -r '.schema.fileName' query-source.json)"
  The catalog has datasets.items, datasets.attachments, and datasets.annotations.
  Functions, methods, properties, and types are shared at the top level.
  The live response lists fields and defaults by dataset. from=items,
  from=attachments, or from=annotations narrows those entries.
  customFields describes the source once.
  The catalog is large. Use jq to read only the entries the task needs:
    jq '.datasets.items.fields[] | select(.path == "title" or .path == "date.year")' "$(jq -r '.schema.fileName' query-source.json)"
    jq '.customFields' query-source.json
  Keep the downloaded catalog while schema.url is unchanged. Refresh the
  live response when the Zotero source or its custom fields change.`;

const datasetsSection = (
  host: Host,
  example: typeof commandExample,
) => `QUERY DATASETS

  Choose the dataset that represents one result row. from=items (the default)
  reads top-level Items outside the trash: start here for papers and books.
  from=attachments reads the Attachments of these Items: start here for
  files and links. from=annotations reads the Annotations on these
  Attachments: start here for highlights, notes, images, and ink. Attachments
  and Annotations in the trash are left out.
  A standalone Attachment, such as a PDF with no parent Item, is in the three
  datasets. As an Item it has itemType "attachment", its own title, no
  creators and no citation key; its attachments list holds the file itself,
  and its annotations list holds the marks of the file. On its Attachment row
  and on its Annotations, item is null. Files with no parent Item, and papers
  without these files:
    ${example({ from: "attachments", filter: "item == null" })}
    ${example({ filter: 'itemType != "attachment"' })}
  Items reach their files through attachments and all their marks through
  annotations. Attachments reach their marks through annotations and their
  parent Item through item. Annotations reach both parents through item and
  attachment. Each record has the vocabulary of its Query Dataset.
  Items also reach their Child Notes outside the trash through notes. A note
  record has indexedKey, key, title, dateAdded, dateModified, library, and its
  parent item; no dataset reads notes as rows. Papers with a Child Note:
    ${example({ filter: "!notes.isEmpty()", fields: "title,notes[].title" })}
  Attachment lists follow Attachment key order. Annotation lists follow
  Attachment key, then Sort Index; a single file's marks follow Sort Index.
  Note lists follow note key order.
  These Relation Lists contain only records in the dataset universes above.
  Use list methods in filters and [] in Projection Paths. A complete record
  projects as its fixed summary; topic=fields lists the summary fields.
  The Attachment default fields are ${listOf(ATTACHMENTS.defaultFields)}.
  Attachments sort by dateModified descending, then Indexed Key.
${
  host.plugin
    ? `  path is null for URL-only or unresolved files; exists is false then.
  Broken linked files:
    ${example({ from: "attachments", filter: 'linkMode == "linked_file" && !exists' })}
`
    : `  The cloud copy cannot check file paths on your computer.
`
}  Files of one paper (replace the citation key with the paper's key):
    ${example({ from: "attachments", filter: 'item.citationKey == "rougierTenSimpleRules2014"', fields: "title,contentType,path" })}
  The annotation default fields are ${listOf(ANNOTATIONS.defaultFields)}.
  Its default sort is ${listOf(ANNOTATIONS.defaultSort.map(({ field, direction }) => `${field} ${direction}`))}.
    ${example({ from: "items", fields: "title,date.year", limit: "5" })}
    ${example({ from: "annotations", fields: "text,item.title,attachment.path", limit: "5" })}
    ${example({ from: "annotations", filter: 'item.indexedKey == "ART2FULL"', fields: "text,item.title", limit: "all" })}`;

const groupSection = (host: Host) => `GROUP RESULTS

  group takes one scalar Projection Path, or one Projection Path with
  exactly one [] whose element is scalar. It works on each Query Dataset and
  on parent paths. Lists and records give a request Fault; name the elements
  with []${
    host.plugin
      ? ", such as tags[].name."
      : `. The tag path depends on the dataset. The examples below
  show how to group papers, files and annotations by tag.`
  } A path with two [] gives a request Fault.
  With an element path, each record joins one group for each distinct
  element value: a paper with the Tags methods and review is in both groups,
  and a paper with two PDF files is in the pdf group once. A record with an
  empty list, or with only null element values, is in the null group.
  Groups use the sort collation, with null last. Rows inside each group keep
  the request's sort, or the dataset default. The limit applies to each group.
  Each group carries value, count before the limit, and rows. totalCount is
  the number of matched records. Element groups can overlap, so their counts
  can add up to more than totalCount. returnedCount is the number of row
  entries returned across all groups. truncated is true when any group was
  cut. limit=all returns every match`;
const groupExamples = (host: Host, example: typeof commandExample) => `
  To count many groups, such as every Tag of a Library, use fields=[] for
  identity-only rows and limit=1: each count is exact before the limit.

  Three most recent marks per paper:
    ${example({ from: "annotations", group: "item.citationKey", limit: "3", sort: "-dateModified" })}
  Papers per year, with each count and one example paper (limit is positive):
    ${example({ group: "date.year", limit: "1", fields: "title,date.year" })}
  Split papers by library:
    ${example({ group: "library", library: "all", limit: "3" })}
  Files by content type:
    ${example({ from: "attachments", group: "fileType" })}
  Papers per tag:
    ${example({ group: "tags[].name", fields: "[]", limit: "1" })}
${
  host.plugin
    ? `  Papers per Collection inside one Collection:
    ${example({ group: "collections[]", filter: 'collections.within("Shared key")', fields: "[]", limit: "1" })}
`
    : `  To list authors, request only the names. Each group has one row.
    ${example({ from: "items", group: "creators[].fullName", fields: "[]", limit: "1" })}
    ${example({ from: "attachments", group: "item.creators[].fullName", fields: "[]", limit: "1" })}
    ${example({ from: "annotations", group: "item.creators[].fullName", fields: "[]", limit: "1" })}
  Papers per Collection:
    ${example({ group: "collections[]", fields: "[]", limit: "1" })}
`
}  Papers per file type (PDF, EPUB, web page):
    ${example({ group: "attachments[].fileType", fields: "[]", limit: "1" })}
  Files per tag:
    ${example({ from: "attachments", group: "tags[]", fields: "[]", limit: "1" })}${
      host.plugin
        ? ""
        : `
  Annotations per tag:
    ${example({ from: "annotations", group: "tags[]", fields: "[]", limit: "1" })}`
    }`;

const valuesSection = (host: Host) => `COLLECTION AND TAG VALUES

  obsidian ${host.plugin ? "vault=<vault> " : ""}${QUERY_VALUES_COMMAND} kind=<collections|tags>
    [library=<selector|all>] [match=<text>] [limit=<n|all>]

  List names before writing a Collection or Tag filter. kind is required.
  Collection values are exact, case-sensitive paths joined by /, including
  empty Collections. Trashed Collections and their subcollections are excluded.
  Tag values are { name, type }, with type manual, auto, or unknown. A name
  used with both types has two entries. Tags on non-trashed records are listed.

  Each Library stays separate. library takes personal, group:<groupID>, or
  all for every Library of the source. Omit it to use ${host.plugin ? "Library scope" : "My Library"}, as for
  zotlit:query. match keeps names containing the text, ignoring letter case
  and accents. Values use the query string order. limit defaults to
  ${DEFAULT_CLI_LIMIT} per Library; limit=all returns every matching value.
  Each Library reports its selector, name, values, totalCount before limit,
  returnedCount, and truncated.
  The envelope also reports identity, libraries, request, returnedCount, and
  truncated. Check identity and Libraries before using a returned name.
  If the inline response is too large, narrow match or reduce limit.

  obsidian ${host.plugin ? "vault=<vault> " : ""}${QUERY_VALUES_COMMAND} kind=collections match=thesis
  obsidian ${host.plugin ? "vault=<vault> " : ""}${QUERY_VALUES_COMMAND} kind=tags library=all limit=all`;

function guideTopics(mode: HostName) {
  const host = HOST[mode];
  const print = host.plugin ? example : cloudExample;
  const annotation = annotationSections(host);

  const help = searchGuide(host);
  return {
    datasets: datasetsSection(host, print),
    filter: `${filterSection(host, print, host.plugin ? filter : (value) => `\`${value}\``)}\n\n${annotation.filter}`,
    search: help.section,
    fields: `${fieldsSection(host, print)}\n\n${annotation.fields}`,
    sort: `${sortSection(host, print)}${help.limit}${sortExample(host, print)}\n\n${annotation.sort}`,
    group: `${groupSection(host)}${help.group}.
  ${HOST[mode].fileExport ? "The answer and output exports carry" : "The answer carries"} groups in place of rows.${groupExamples(host, print)}`,
    results: `${resultsSection(mode, help.exportMatches)}\n  ${codeList(Object.entries(SEARCH_WARNING_HINTS))}`,
    schema: HOST[mode].fileExport
      ? SCHEMA_SECTION
      : `SCHEMA AND SOURCE FIELDS

  ${QUERY_SCHEMA_COMMAND} returns identity, schema, customFields and defaults.
  Choose from=items, from=attachments or from=annotations to see the
  fields and defaults for one dataset. schema.url links to the catalog.
  Read topic=search for the conditions available on this library.`,
    values: valuesSection(host),
    read: pdfReadSection(host, {
      findPaper: print({
        filter: 'title.contains("Exact")',
        fields: "title,attachments[].indexedKey",
      }),
      codes: codeList(Object.entries(PDF_READ_HINTS[mode])),
    }),
    cancel: HOST[mode].cancellation
      ? `${CANCEL_SECTION}\n\n${annotation.cancel}`
      : "",
  } as const satisfies Record<string, string>;
}

const GUIDE_TOPICS = guideTopics("plugin");
const CLOUD_TOPICS = guideTopics("cloud");
export type GuideTopic = keyof typeof GUIDE_TOPICS;
export const GUIDE_TOPIC_NAMES = Object.keys(
  GUIDE_TOPICS,
) as readonly GuideTopic[];

const libraryExamples = (
  host: Host,
  example: typeof commandExample,
) => `LIBRARIES
  library names one Library: personal (My Library), or group:<groupID>.
  The group ID is the number in the group's address on zotero.org.
    ${example({ library: "personal", limit: "5" })}
  library also takes a comma list, a JSON array, or all for every Library:
    ${example({ library: "all", limit: "5" })}
  Name each Library once. Omit library to use ${host.plugin ? "the Library scope setting" : "My Library"}.

EXAMPLES
  ${example({ filter: 'tags.contains("to-read")', fields: "title,date.year,creators[0].fullName", limit: "20" })}
  ${example({ filter: 'itemType == "journalArticle" && dateAdded >= today() - duration("30 days")', sort: "title" })}`;

const LIBRARY_EXAMPLES = libraryExamples(HOST.plugin, example);
const CLOUD_LIBRARIES = libraryExamples(HOST.cloud, cloudExample);

export function guideTopicNames(mode: HostName) {
  return GUIDE_TOPIC_NAMES.filter(
    (topic) => topic !== "cancel" || HOST[mode].cancellation,
  );
}

function quickstart(mode: HostName) {
  const names = guideTopicNames(mode);
  return `ZotLit Query

ZotLit Query reads items, attachments, and annotations in your Zotero libraries.
It returns the selected values as JSON. Choose the dataset with from=items,
from=attachments, or from=annotations.

WORKFLOW
  ${
    HOST[mode].fileExport
      ? `Put vault=<vault> before each command and check identity in its JSON answer.
  1. Get the schema download, source custom fields, and CLI defaults.
     Read topic=schema to download once and inspect entries with jq.`
      : `1. Read the dataset fields and defaults with ${QUERY_SCHEMA_COMMAND}.`
  }
  2. Run a query with filter, fields, sort, and limit.
  3. On ok false, read diagnostic.report before you change the request.
  4. To answer from the text of a paper, read its pages with ${PDF_READ_COMMAND}.
     Read topic=read first.

SYNOPSIS
  obsidian ${QUERY_SCHEMA_COMMAND}
  obsidian ${QUERY_VALUES_COMMAND} kind=<collections|tags> [library=<selector|all>] [match=<text>] [limit=<n|all>]
  ${querySynopsis(mode)}${HOST[mode].cancellation ? `\n  obsidian ${QUERY_CANCEL_COMMAND} id=<id>` : ""}
  ${PDF_READ_SYNOPSIS}
  obsidian ${QUERY_GUIDE_COMMAND} [topic=<${names.join("|")}>]

DEFAULTS
${
  HOST[mode].plugin
    ? `  Without arguments, from defaults to items. The query reads the Libraries
  that ZotLit searches (the Library scope setting) as one result set and
  returns at most ${DEFAULT_CLI_LIMIT} rows, sorted by ${ITEM_DEFAULT_SORT_TEXT}.
  Each row has ${ITEM_DEFAULT_FIELD_LIST}.
  defaults.items.library in the schema response names their source: the
  Library scope setting. defaults.attachments and defaults.annotations describe
  the other dataset defaults.

`
    : `  The default dataset is Items in My Library. The default limit is ${DEFAULT_CLI_LIMIT}.
  Each row has ${ITEM_DEFAULT_FIELD_LIST}.

`
}${HOST[mode].plugin ? LIBRARY_EXAMPLES : CLOUD_LIBRARIES}

TOPICS
  ${names.join(", ")}
  Read one topic with obsidian ${QUERY_GUIDE_COMMAND} topic=<name>.${
    HOST[mode].plugin
      ? `

SEE ALSO
  obsidian help ${QUERY_COMMAND}`
      : ``
  }`;
}

function renderer(mode: HostName) {
  const topics = mode === "plugin" ? GUIDE_TOPICS : CLOUD_TOPICS;
  return (topic: GuideTopic | null): string =>
    topic === null
      ? [quickstart(mode), ...Object.values(topics).filter(Boolean)].join(
          "\n\n",
        )
      : topics[topic];
}

export const renderGuide = renderer("plugin");

export const guideFor = renderer;

examples.push(...ANNOTATION_GUIDE_EXAMPLES);

const guideParams = (names: readonly GuideTopic[]) =>
  cliParams({
    topic: Schema.optionalKey(
      cliLiterals(names, (input) => `topic '${input}' is not a guide topic.`),
    ),
  }).pipe(cliMap(({ topic }): GuideTopic | null => topic ?? null));

export function decodeGuideArguments(
  params: CliInput,
  mode: HostName = "plugin",
): Effect.Effect<GuideTopic | null, CliRejection> {
  return decodeCliParams(params, guideParams(guideTopicNames(mode)), {
    command: QUERY_GUIDE_COMMAND,
  });
}
