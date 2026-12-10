# Item Query has a field-oriented contract

`@zotlit/item-query` accepts one full Filter Expression for selection and one or more Target Libraries across three Query Datasets — Item Query, Attachment Query, and Annotation Query ([ADR 0071](0071-zotlit-query-is-one-command-over-three-datasets-with-relation-lists.md)) — with `library` as a field of every dataset. The records of all Target Libraries are filtered, sorted, and limited as one result set; each Zotero Key, Tag, and Collection path matches inside the Library of its record. Projection accepts documented template-style accessors, sorting accepts top-level scalar fields and eligible parent scalar paths, and each result row contains only the selected values plus the record's Indexed Key. This contract gives human and agent callers predictable data without exposing the database Item structure or introducing computed-column syntax.

The evaluator adopts the proof of concept's ZotLit-owned semantics for field aliases, custom fields, relations, partial dates, Temporal values, null propagation, and functions. Obsidian Bases compatibility is not part of the contract.

Query Rows use ZotLit's template base-data vocabulary. Item Query extends it with collections, Relation Lists of records (`attachments`, `annotations`, and `notes`), and a `custom` object that preserves exact custom-field names without colliding with reserved fields. Its wire adapter serializes Temporal values as ISO strings. This preserves source values such as `date.raw` while allowing precise Projection Paths such as `date.year`.

Filtering, projection, and sorting have explicit capability vocabularies. Filters retain the proof of concept's evaluator values, including string lists for creators, tags, and collections. Projection exposes the richer template base-data structures. Sorting accepts scalar fields and eligible parent paths (see [ADR 0071](0071-zotlit-query-is-one-command-over-three-datasets-with-relation-lists.md), [ADR 0074](0074-zotlit-query-first-author-is-the-first-primary-creator.md), and [ADR 0075](0075-zotlit-query-last-activity-takes-the-uses-from-the-request.md)). `accessDate` has one value in all three: a timestamp, or a calendar day when Zotero stores only a day, and a calendar day sorts from its start in the query time zone. The query schema states which operations each field or path supports.

Filter requests are validated against that schema before database execution. An unknown field, function, or unsupported capability fails the complete query, while a known field that one Item lacks evaluates as null. Arbitrary custom-field names use `custom["exact source name"]`; identifier-safe, non-colliding custom fields can also retain their bare-name filter form.

Each Query Row has the shape `{ indexedKey, values }`, where `values` is a flat map keyed by the requested Projection Paths. Paths use the template accessor grammar: dotted identifier access, numeric array indexes, JSON-quoted brackets for arbitrary keys, and an explicit `[]` to reach a list element. Array access is exact and does not vectorize implicitly.

Every requested Projection Path is present in `values`. A missing scalar, custom value, or array element is null, while an Item with no values for a requested relation list returns an empty list. A path that the schema does not define is a request error.

Six edge policies refine the adopted semantics. A known function with a wrong argument count or a wrong literal type fails the complete query, while a failure that depends on one Item's data evaluates as null. Null is falsy wherever a filter reads a truth value: the match, `&&`, `||`, an `if` condition, and the operand of `!`, so `!x` is true when `x` is null. Each query uses one instant and one time zone, and that zone defines every calendar day. String equality and matching are exact, with no type coercion; ordering uses one fixed `en` collator. A bare name that matches a built-in field, alias, or reserved name always means the built-in. Relation lists keep one element for each source row, and a Collection element is its root-first path.

## Field registry, labels, and sort keys

Keep field Search Terms in the field picker vocabulary. Search Terms can help find a field but do not give it another name in a filter. Match the start of the term or one of its words, with substring matching for Han text because it has no word separators. Skip scattered-letter matching so the full vocabulary does not overwhelm results.

The projected sort-key conversion and the runtime sort share one rule. A Zotero multipart date sorts by the first day its precision permits, so a bare year can tie with January 1. Stored-string candidate lowering can use base-field aliases only when the registry's filter reader uses that stored value.

## Filter planning and evaluation

Use one validated tree for candidate planning and evaluation.

Use exact bracket access to disambiguate a custom field. Reserve `formula` as the first segment of a Formula reference.

Keep Zotero field values as text, even when SQLite stores a number. RegExp literals are available during evaluation and stay outside Query Rows. Use the same fixed `en` collator for sort, ordered comparisons, and Tag and Collection ordering so the host locale cannot change the result.

## Evaluator edge cases

Keep list sorting stable. Adding a calendar month can clamp a day at the month end.

Repeat accepts an integer from 0 through 10,000 and caps the resulting string at 1,000,000 code units. A regular expression pattern uses JavaScript flags and capture substitutions. Reset its match position on each evaluation, including each element in a list expression.

Check the large-list match count in the unit test. Measure elapsed time in a benchmark because machine load can change it.

Type-specific field values take precedence over the stored base field. A same-named custom field is separate and field lookup is case-sensitive. A Collection leaf name alone identifies only a top-level Collection.

Use a single clock read across a query. A calendar-only access date sorts from midnight in the query zone, so its position relative to a stored UTC timestamp can change with the zone or daylight saving.

Check an ambiguous dotted field against the active source. If its prefix exists, the suffix keeps its property meaning. Otherwise report the invalid dotted access and suggest the exact bracket form when the source has that dotted field.

Use the same Projection Path text formatter in the Query View and the CSV and TSV exports.
