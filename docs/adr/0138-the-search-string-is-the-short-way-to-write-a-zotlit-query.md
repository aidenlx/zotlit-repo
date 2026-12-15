# The search string is the short way to write a ZotLit Query

Decided by the maintainer on 2026-12-15 (one query, no operators, the keys, the levels, a value that does not exist), with the rules of the lead and of the owner of S1-6a. It extends [ADR 0071](0071-zotlit-query-is-one-command-over-three-datasets-with-relation-lists.md), where a `search=` argument was deferred.

## Context

ZotLit Query has two inputs that select rows. `filter` is a Filter Expression that tests the row ([ADR 0062](0062-zotlit-owns-filter-expression-language.md), [ADR 0064](0064-item-query-has-a-field-oriented-contract.md)). `search` (#1249) is words that match a search unit: the item record, an annotation or an abstract. A researcher in the Search View, a command and an agent also need conditions in the search text, such as `author:Posner year:1980..1995 attention`. A condition is yes or no, and it combines with and, or and not. Words give matches with a place and an order, and an index can cut them. So words do not go into the Filter Expression, and the search text gets no operators.

## Decision

1. **One query, two ways to write it.** The Filter Expression is the full way. The search string is the short way: the engine reads each search string as words and conditions. A query with or, groups or functions has no search string.
2. **No operators.** `OR`, `AND` and `NOT` in capitals, `|` and a parenthesis between words stay words. The answer gives an `operator` hint that the full filter does this.
3. **Keys.** `tag`, `author`, `year`, `type`, `collection` and `color`, in any letter case. `-` before a key excludes. `：` is `:`. An unknown key, and a key with no value, is text. A value with a space is in quotes: `author:"Michael Posner"`. `color`, `type` and `year` also take a list with `,` or `，` that means one of them: `color:red,yellow` is `color:red color:yellow`. Their values are closed sets with no comma. A list with a space is quoted whole: `type:"book,Book Section"`. `tag`, `author` and `collection` do not split at a comma, because a tag can have one. A `)` at the end of a value with no `(` is text of its own, so in `(memory OR tag:theory)` the tag is `theory` and the answer gives the `operator` hint.
4. **Values.** The engine compares the typed value with a name after it folds both as the search folds words (the rule of Zotero's `normalizeForSearch`: no letter case, no accents, ø as o, ß as ss).
   - `tag`: the whole name of a tag.
   - `collection`: a collection whose root-first path ends with the value at a `/`, so the name of a collection at any depth, or a path such as `Thesis/Methods`. A collection includes its subcollections.
   - `author`: each word of the value is a word of the name of one creator, in any order: `Posner`, `"Posner Michael"`. A value in Chinese, Japanese or Korean script also matches the name without its space, family part first or given part first, so `张三` and `"三 张"` find the creator with the family name 张 and the given name 三.
   - `year`: `2019`, `2015..2019`, `2015..` or `..1990`. A range in the wrong order is put right. Other text is a request error that gives these forms.
   - `type`: the id (`journalArticle`) or the label that Zotero shows in English or in Chinese (`"Journal Article"`, `期刊文章`). Letter case, spaces and `-` do not count.
   - `color`: a color name that ZotLit gives to the colors of Zotero (`yellow`, `red`, `green`, `blue`, `purple`, `magenta`, `orange`, `gray`, `plum`; `orange` is two hex values) or a hex value with or without `#` (`#ff6666`, `ff6666`). Zotero keeps the color of an annotation as it gets it, so a hex value finds `#FF6666` and `#ff6666`.
5. **A value that does not exist.** A tag or a collection that no Target Library has, and a type or a color name that Zotero does not know, gives no row, and an excluded one removes no row. A known type or color with no record in the Target Libraries is a valid value with no row, and it is not marked. The answer marks the condition `unknown`, so that a screen can offer the fix and a command can print it. An author or a hex value with no match is not marked. The answer marks an author with no match when the listing of creators exists (S1-6b).
6. **The same key more than one time.** A paper has one year and one type, and an annotation has one color, so these mean one of them. A paper has many tags, authors and collections, so these mean all of them. Each excluded value is excluded.
7. **Levels.** `author`, `year`, `type` and `collection` test the paper. `color` tests an annotation. `tag` tests the paper or the annotation. The unit that a condition tests:
   - **With words, the unit is the match.** A paper condition keeps or removes all the matches of its paper. A positive `color` keeps only the annotation matches of that color. An excluded `color` removes the annotation matches of that color and keeps the other matches. A tag of the paper keeps all its matches, and a tag of an annotation keeps that annotation. Example: `color:red memory` gives the red annotations with "memory", and not a paper with a red annotation in one place and "memory" in another. `-color:red memory` removes only the red matches.
   - **With no word on Items and Attachments, the unit is the row.** Positive conditions on an annotation hold together on one annotation. An excluded condition is the exact complement of its positive form. Example: `color:red` gives the papers with a red annotation, and `-color:red` the papers with no red annotation. `color:red -color:yellow` gives the papers with a red annotation and no yellow one. `color:red tag:x` needs one red annotation that has the tag x, or whose paper has it.
   - **On Annotations, the annotation is the unit and the row**, so each condition tests the row.
8. **Conditions with no word** are a valid search. A word to exclude needs a word to find: `-memory author:Posner` is a request error, because an exclusion over a set of matches that the index can cut would show rows that must be gone. The full filter can exclude a word of the title. The engine reads no index. The rows are those of the filter, in the default order of the dataset. `sort=relevance`, `matches` and `matchCount` are request errors, because no word gives a match.
9. **One evaluator.** A condition on the row becomes nodes of the Filter Expression, joined with `&&` to the filter of the request, so the evaluator and the candidate plans decide as for a typed filter. A condition on the match is a part of the search: the search port tests it in SQL on each hit after the ranked window, in the statement that joins the window to its units, in turns. It never runs in the ranked read of the full-text index.
10. **The answer.** `search` gives the words (`terms`), the `conditions` (key, value as typed, excluded, unknown), the `hints`, the coverage of each index, and the search text split in two parts. `filter` is the Filter Expression of the conditions on the row, or null. `rest` is the search text that stays, the words and the conditions on the match, or null. On Items and Attachments a tag condition with words stays in `rest`; on Annotations it is in `filter`, as each condition there. A value that finds several stored names, such as `to-read` and `To-Read`, lowers to all of them (`tags.containsAny(...)`). `{search: rest, filter: <filter of the request> && filter}` gives the same rows and the same matches as the request. "Open as Query View" carries `filter` to the filter and `rest` to the search of the query file. "Explain search terms" reads the same fields. The fields are additions, so the contract version stays 4 ([ADR 0065](0065-item-query-cli-is-versioned-and-self-describing.md)).

## The language

`author` needs two things from the Filter Expression language: text folded as the search folds words, and the parts of a name in the other order. The second exists, `value.split(" ").reverse().join("")`. The first is the text method `fold()`, which calls `searchFold` of `@zotlit/shared`, the one fold of ZotLit (#1271). Every value lookup of the search string uses the same function. Thus `author:Posner` lowers to a test of `value.fold()` on each element of `creators`, and the answer shows that text in `filter`.

## Out of scope

- Or, groups and functions: the full filter.
- The listing of values with counts, completion, and the flag, the guide and the schema of `zotlit:query` (S1-6b). Each screen (S1-7).
- Notes and PDF pages as units come with S1-N and S2-5. A condition on the match tests them by the same rule: a note or a page has no color.

## Considered options

- **Words as a function of the Filter Expression** (`search("memory")`): under or and not, a match has no place and no order.
- **The search string as a second grammar with or and groups**: two grammars for one engine. The maintainer chose the full filter for a complex query.
- **The condition on the match in the ranked read of the index**: a condition that holds for 1 % of the units reads the index in one statement, above the stop budget of [ADR 0134](0134-the-zotero-database-path-meets-phone-budgets-and-keeps-no-cache-of-library-data.md).
- **The condition on the match through the evaluator on hydrated annotation records**: one more hydration for each hit and a second dataset in the Item engine, for two SQL clauses.
- **Values without a lookup, as `tags.icontains(...)`**: no candidate plan for that form, and no way to say that a value does not exist.
- **With no word, the paper and each of its annotations as units**: `-color:red` then removes no paper, a trap.
- **The family and given parts as new members of a creator in the filter**: a larger change of the language than the reversed parts, which the language already has.

## Consequences

- The Search View, `zotlit:query search=` and MCP send the text, and no client lowers it. The input of the Search View uses `parseSearch` and `SEARCH_KEYS` of `@zotlit/shared` for its highlight.
- A `tag` condition reads the tag names in pages of tag IDs, compares each with the folded values, and reads `itemTags` by its tag index only for a name that matches, to check that a Target Library uses it. A `collection` condition reads the collection paths of each Target Library once for each request.
- A new key is one entry in the key table of `packages/item-query/src/search-conditions.ts`.
