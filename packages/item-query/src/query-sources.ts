import { Array as Arr, Effect } from "effect";

import {
  readCollectionPaths,
  readCreators,
  readFieldVocabulary,
  readNamedCreators,
  readNamedPapers,
  readUsedTagNames,
} from "@zotlit/db/item-query";
import type { CollectionPaths, FieldVocabulary } from "@zotlit/db/item-query";
import { searchFold } from "@zotlit/shared/search-fold";
import { formatIndexedKey, parseIndexedKey } from "@zotlit/zotero-types/keys";

import type { CandidateSources } from "./candidate-plan.ts";
import type { NamedPaper } from "./citation-conditions.ts";
import { customFieldError, missingCustomField } from "./custom-field-uses.ts";
import { fullName } from "./fields.ts";
import { asciiNameWords, isNamed } from "./filter-functions.ts";
import type { FormulaSourceCheck } from "./formulas.ts";
import type { LoadRequest } from "./record-loader.ts";
import type { ItemQueryRequest, TargetLibrary } from "./request.ts";
import type { SearchVocabulary } from "./search-conditions.ts";
import type { CitationsRequest, SearchIndexState } from "./search.ts";
import { ItemQuerySearch, NO_PDF_TEXT, noCitations } from "./search.ts";
import { ItemQueryTuning } from "./tuning.ts";

const ITEM_KEY_LENGTH = 8;

export const openQuerySources = Effect.sync(() => {
  let fields: FieldVocabulary | undefined;
  let citationsState: SearchIndexState | undefined;
  const paths = new Map<number, CollectionPaths>();
  const readVocabulary = Effect.fnUntraced(function* () {
    if (!fields) fields = yield* readFieldVocabulary;
    return fields;
  });
  const collectionPaths = Effect.fnUntraced(function* (library: TargetLibrary) {
    const found = paths.get(library.libraryID);
    if (found) return found;
    const loaded = yield* readCollectionPaths(library);
    paths.set(library.libraryID, loaded);
    return loaded;
  });
  const checkCustomFields = Effect.fnUntraced(function* (
    plan: LoadRequest<unknown>,
  ) {
    const { filter, paths, group, formulas = [] } = plan;
    if (
      (filter?.customFields.length ?? 0) === 0 &&
      !formulas.some((formula) => formula.plan.customFields.length > 0) &&
      !paths.some((path) => path.customField !== null) &&
      !(group && group.customField !== null)
    )
      return;
    const vocabulary = yield* readVocabulary();
    const error = customFieldError(plan, vocabulary.customFieldNames);
    if (error) return yield* error;
  });
  const formulaSourceCheck = Effect.fnUntraced(function* (
    request: Pick<ItemQueryRequest, "formulas" | "onFormulaFault">,
  ) {
    if (
      request.onFormulaFault !== "leave-out" ||
      Object.keys(request.formulas ?? {}).length === 0
    )
      return undefined;
    const { customFieldNames } = yield* readVocabulary();
    const check: FormulaSourceCheck = (plan) =>
      missingCustomField(plan, customFieldNames);
    return check;
  });
  const readCitations = Effect.fnUntraced(function* (
    libraries: readonly TargetLibrary[],
    request: Omit<CitationsRequest, "libraryIDs">,
  ) {
    const port = yield* ItemQuerySearch;
    return port
      ? yield* port.citations({
          ...request,
          libraryIDs: libraries.map(({ libraryID }) => libraryID),
        })
      : noCitations(NO_PDF_TEXT);
  });
  const citingPaperCounts = Effect.fnUntraced(function* (
    libraries: readonly TargetLibrary[],
  ) {
    const countsOf = (papers: readonly string[]) =>
      readCitations(libraries, { direction: "citing", papers });
    // Before the counts: citations that ZotLit finds between the two must not make old counts look complete.
    citationsState ??= (yield* countsOf([])).state;
    return (papers: readonly string[]) =>
      Effect.map(
        countsOf(papers),
        (found) =>
          new Map(
            Array.from(found.papers).flatMap(([key, { length }]) =>
              length === 0 ? [] : [[key, length] as const],
            ),
          ),
      );
  });
  const isAuthorOf = Effect.fnUntraced(function* (
    itemIDs: readonly number[],
    value: string,
  ) {
    const { scanPageSize } = yield* ItemQueryTuning;
    for (const chunk of Arr.chunksOf(itemIDs, scanPageSize)) {
      const creators = yield* readCreators(chunk);
      if (creators.some((creator) => isNamed(fullName(creator), value)))
        return true;
    }
    return false;
  });
  /** Whether a paper of the Libraries has an author that each value names. A value for which the index of papers gives no answer is not in the result. */
  const authorsInIndex = Effect.fnUntraced(function* (
    libraries: readonly TargetLibrary[],
    values: ReadonlySet<string>,
  ) {
    const answers = new Map<string, boolean>();
    const port = yield* ItemQuerySearch;
    if (!port) return answers;
    for (const value of values) {
      const papers = yield* Effect.forEach(
        libraries,
        ({ libraryID }) => port.namedPapers({ libraryID, names: [value] }),
        { concurrency: 1 },
      );
      if (!papers.every((own) => own !== null)) continue;
      const isAuthor = yield* isAuthorOf(papers.flat(), value);
      answers.set(value, isAuthor);
    }
    return answers;
  });
  const searchVocabulary = (
    libraries: readonly TargetLibrary[],
  ): SearchVocabulary => ({
    tags: (folded) =>
      Effect.gen(function* () {
        const { scanPageSize } = yield* ItemQueryTuning;
        return yield* readUsedTagNames(
          libraries,
          (name) => folded.has(searchFold(name)),
          scanPageSize,
        );
      }),
    collections: () =>
      Effect.gen(function* () {
        const texts = new Set<string>();
        for (const library of libraries)
          for (const path of (yield* collectionPaths(library)).values())
            texts.add(path.join("/"));
        return [...texts];
      }),
    creators: (typed) =>
      Effect.gen(function* () {
        const { scanPageSize } = yield* ItemQueryTuning;
        const inIndex = yield* authorsInIndex(libraries, typed);
        const known = [...typed].filter((value) => inIndex.get(value));
        const values = [...typed].filter((value) => !inIndex.has(value));
        if (values.length === 0) return new Set(known);
        const used = yield* readNamedCreators(
          libraries,
          values.map((value) => ({
            words: asciiNameWords(value),
            named: (creator) => isNamed(fullName(creator), value),
          })),
          scanPageSize,
        );
        return new Set([...known, ...values.filter((_, index) => used[index])]);
      }),
    papers: (folded) =>
      Effect.gen(function* () {
        const itemKeys = [...folded].flatMap((text) => {
          const parsed = parseIndexedKey(
            text.slice(0, ITEM_KEY_LENGTH).toUpperCase() +
              text.slice(ITEM_KEY_LENGTH),
          );
          return parsed ? [{ text, ...parsed }] : [];
        });
        const papers = yield* readNamedPapers(libraries, {
          keys: itemKeys.map(({ key }) => key),
          isNamed: (citationKey) => folded.has(searchFold(citationKey)),
        });
        const named = new Map<string, NamedPaper[]>();
        for (const { libraryID, key, title, citationKey } of papers) {
          const { groupID } = libraries.find(
            (library) => library.libraryID === libraryID,
          )!;
          const texts = new Set([
            ...(citationKey === null ? [] : [searchFold(citationKey)]),
            ...itemKeys.flatMap((typed) =>
              typed.key === key &&
              (typed.groupID === null || typed.groupID === groupID)
                ? [typed.text]
                : [],
            ),
          ]);
          for (const text of texts) {
            const known = named.get(text) ?? [];
            named.set(text, [
              ...known,
              { indexedKey: formatIndexedKey(key, groupID), title },
            ]);
          }
        }
        return named;
      }),
    citations: (request) => readCitations(libraries, request),
  });
  const sources = {
    vocabulary: readVocabulary,
    collectionPaths,
    searchVocabulary,
    citingPaperCounts,
    citationsState: () => citationsState,
    checkCustomFields,
    formulaSourceCheck,
    candidateContext: (library: TargetLibrary): CandidateSources => ({
      library,
      vocabulary: fields ?? null,
      collectionPaths: paths.get(library.libraryID),
    }),
  };
  return sources;
});
export type QuerySources = Effect.Success<typeof openQuerySources>;
