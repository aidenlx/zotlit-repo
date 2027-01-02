import { DateTime, Effect } from "effect";

import { creatorFieldModeToName } from "@zotlit/db/domain";
import {
  readCollectionPaths,
  readLibraryCreators,
} from "@zotlit/db/item-query";
import type {
  CitationsRequest,
  ItemQueryRequest,
  ProjectionValue,
  QueryDataset,
  QueryRow,
  SearchKind,
} from "@zotlit/item-query";
import {
  ANNOTATIONS,
  consumeQuery,
  creatorLineOf,
  fullName,
  ItemQuerySearch,
  ITEMS,
  NO_PDF_TEXT,
  noCitations,
  paperOfItems,
  readSearch,
} from "@zotlit/item-query";
import type { CloudPages } from "@zotlit/item-query/cloud-pages";
import { searchFold } from "@zotlit/shared/search-fold";
import type { SearchKey } from "@zotlit/shared/search-string";
import { formatIndexedKey } from "@zotlit/zotero-types/keys";

import type { CreatorName } from "./author-values.ts";
import { AuthorIndex } from "./author-values.ts";
import type {
  CollectionCount,
  PaperCount,
  SearchValues,
  ValueCount,
  YearCount,
} from "./value-counts.ts";
import { canWrite, narrow, paperTexts } from "./value-counts.ts";

/** The most tags, authors or papers in one answer: a large library has 100,000 authors, and the copy of that list to the window would block it. */
const VALUES_LIMIT = 2_000;

export interface SearchValuesRequest {
  readonly key: SearchKey;
  /** The rest of the search, or null for the whole library. */
  readonly search: string | null;
  readonly searchKinds?: readonly SearchKind[];
  readonly cloudPages?: CloudPages;
  /** Narrows tags, authors and papers before the limit. */
  readonly typed: string;
}

export type SearchValuesReply =
  | { readonly kind: "result"; readonly values: SearchValues }
  | { readonly kind: "failed" };

type Libraries = ItemQueryRequest["libraries"];

const isList = (
  value: ProjectionValue | undefined,
): value is readonly ProjectionValue[] => Array.isArray(value);

const list = (value: ProjectionValue | undefined): readonly ProjectionValue[] =>
  isList(value) ? value : [];

const texts = (value: ProjectionValue | undefined): readonly string[] =>
  typeof value === "string"
    ? [value]
    : list(value).flatMap((element) => texts(element));

const eachRow = (
  dataset: QueryDataset,
  request: Omit<ItemQueryRequest, "limit">,
  take: (
    row: QueryRow,
    of: { readonly item: string; readonly paper: string },
  ) => void,
) =>
  consumeQuery(
    dataset,
    { ...request, limit: null, copies: "each" },
    ({ paperOf }) =>
      Effect.succeed({
        write: (rows: readonly QueryRow[]) =>
          Effect.sync(() => {
            for (const row of rows) {
              const item =
                row.itemIndexedKey ??
                row.attachmentIndexedKey ??
                row.indexedKey;
              take(row, { item, paper: paperOf?.get(item) ?? item });
            }
          }),
        end: Effect.void,
      }),
  );

const eachGroup = (request: ItemQueryRequest, group: string) =>
  consumeQuery(
    ITEMS,
    { ...request, fields: [], group, limit: 1 },
    ({ groups = [] }) =>
      Effect.sync(() => {
        const counts = Array.from(groups, ({ value, count }) => ({
          value,
          count,
          papers: null,
        }));
        return { write: () => Effect.void, end: Effect.succeed(counts) };
      }),
  );

const papersByValue = Effect.fnUntraced(function* (
  { rest, papers }: Reads,
  field: "date.year" | "itemType",
) {
  // With no such condition each item is a paper, so the groups of the engine count papers.
  if (!rest.citations) return yield* eachGroup(papers, field);
  const found = new Map<ProjectionValue, Set<string>>();
  yield* eachRow(
    ITEMS,
    { ...papers, fields: [field] },
    ({ values }, { paper }) => {
      const value = values[field] ?? null;
      found.set(value, (found.get(value) ?? new Set()).add(paper));
    },
  );
  return Array.from(found, ([value, own]) => ({
    value,
    count: own.size,
    papers: own,
  }));
});

/** The papers of each value, where values that the search reads as one are one. */
class Tally {
  readonly #papers = new Map<string, Set<string>>();
  readonly #forms = new Map<string, Map<string, number>>();

  add(paper: string, values: readonly string[]): void {
    for (const value of new Set(values)) {
      const key = searchFold(value);
      const papers = this.#papers.get(key) ?? new Set();
      this.#papers.set(key, papers.add(paper));
      const forms = this.#forms.get(key) ?? new Map<string, number>();
      this.#forms.set(key, forms.set(value, (forms.get(value) ?? 0) + 1));
    }
  }

  get values(): readonly ValueCount[] {
    return Array.from(this.#papers, ([key, papers]) => {
      const forms = [...(this.#forms.get(key) ?? [])];
      const [[value] = [key]] = forms.toSorted((a, b) => b[1] - a[1]);
      return { value, papers: papers.size };
    });
  }
}

interface Rest {
  readonly text: string | null;
  readonly words: boolean;
  readonly citations: boolean;
  readonly tags: { readonly named: boolean; readonly excluded: boolean };
  readonly colors: { readonly named: boolean; readonly excluded: boolean };
}

function readRest(text: string | null): Rest {
  const read = text === null ? null : readSearch(text);
  const known = read === null || "problem" in read ? null : read;
  const conditions = known?.tokens.flat() ?? [];
  const uses = (key: SearchKey) => {
    const own = conditions.filter(({ name }) => name === key);
    return {
      named: own.some(({ excluded }) => !excluded),
      excluded: own.some(({ excluded }) => excluded),
    };
  };
  return {
    text: known === null ? null : text,
    words: (known?.terms.length ?? 0) > 0,
    citations: uses("cites").named || uses("citedby").named,
    tags: uses("tag"),
    colors: uses("color"),
  };
}

interface Reads {
  readonly rest: Rest;
  readonly libraries: Libraries;
  readonly typed: string;
  readonly papers: Omit<ItemQueryRequest, "limit">;
  /** The annotations that the rest finds, or null when the search looks at no annotation. */
  readonly annotations: Omit<ItemQueryRequest, "limit"> | null;
}

const itemKeys = Effect.fnUntraced(function* ({ papers }: Reads) {
  const keys = new Set<string>();
  yield* eachRow(ITEMS, { ...papers, fields: [] }, ({ indexedKey }) => {
    keys.add(indexedKey);
  });
  return keys;
});

/**
 * A search with words tests a tag or a color on the annotation that matched. A search with no word tests a color and the tags beside it on one annotation, and an excluded tag or color on all annotations of the paper.
 */
const readAnnotations = Effect.fnUntraced(function* (
  reads: Reads,
  fields: readonly string[],
  take: (row: QueryRow, paper: string) => void,
) {
  const { rest, annotations } = reads;
  if (annotations === null) return;
  const within =
    !rest.words && (rest.tags.excluded || rest.colors.excluded)
      ? yield* itemKeys(reads)
      : null;
  yield* eachRow(
    ANNOTATIONS,
    { ...annotations, fields },
    (row, { item, paper }) => {
      if (within?.has(item) ?? true) take(row, paper);
    },
  );
});

const tagValues = Effect.fnUntraced(function* (reads: Reads) {
  const { rest, papers, typed } = reads;
  const tally = new Tally();
  const own = "tags[].name";
  if (!rest.colors.named) {
    const fields = rest.words
      ? [own]
      : [own, "attachments[].tags", "annotations[].tags"];
    yield* eachRow(ITEMS, { ...papers, fields }, ({ values }, { paper }) =>
      tally.add(
        paper,
        fields.flatMap((field) => texts(values[field])),
      ),
    );
  }
  if (rest.words || rest.colors.named) {
    const fields = ["tags", "attachment.tags", "item.tags[].name"];
    yield* readAnnotations(reads, fields, ({ values }, paper) =>
      tally.add(
        paper,
        fields.flatMap((field) => texts(values[field])),
      ),
    );
  }
  const fitting = narrow(
    tally.values.filter(({ value }) => canWrite(value)),
    typed,
  );
  return {
    key: "tag",
    values: fitting.slice(0, VALUES_LIMIT),
    cut: fitting.length > VALUES_LIMIT,
  } satisfies SearchValues;
});

const creatorNames = (value: ProjectionValue | undefined): CreatorName[] =>
  list(value).flatMap((creator) => {
    if (typeof creator !== "object" || creator === null) return [];
    const { family, literal, fullName } = creator as Readonly<
      Record<string, ProjectionValue>
    >;
    return typeof fullName === "string" && typeof family === "string"
      ? [
          {
            family,
            fullName,
            literal: typeof literal === "string" ? literal : null,
          },
        ]
      : [];
  });

const libraryAuthors = (libraries: Libraries, index: AuthorIndex) =>
  readLibraryCreators(
    libraries.toSorted((a, b) =>
      formatIndexedKey("", a.groupID) < formatIndexedKey("", b.groupID)
        ? -1
        : 1,
    ),
    (paper, creators) =>
      index.add(
        paper,
        creators.map((creator) => {
          const isOneName =
            creatorFieldModeToName(creator.fieldMode) === "nameOnly";
          return {
            family: isOneName ? "" : creator.lastName,
            literal: isOneName ? creator.lastName : null,
            fullName: fullName(creator),
          };
        }),
      ),
  );

const authorValues = Effect.fnUntraced(function* ({
  rest,
  libraries,
  papers,
  typed,
}: Reads) {
  const index = new AuthorIndex();
  yield* rest.text === null
    ? libraryAuthors(libraries, index)
    : eachRow(
        ITEMS,
        { ...papers, fields: ["creators"] },
        ({ values }, { paper }) =>
          index.add(paper, creatorNames(values.creators)),
      );
  const found = yield* index.values(typed, VALUES_LIMIT);
  return { key: "author", ...found } satisfies SearchValues;
});

const yearValues = Effect.fnUntraced(function* (reads: Reads) {
  const groups = yield* papersByValue(reads, "date.year");
  const lastYear = new Map<string, number>();
  const utc = yield* DateTime.now;
  const now = DateTime.setZone(utc, DateTime.zoneMakeLocal());
  return {
    key: "year",
    thisYear: DateTime.toParts(now).year,
    years: groups
      .flatMap(({ value, ...own }) =>
        typeof value === "number" ? [{ year: value, ...own }] : [],
      )
      .toSorted((a, b) => a.year - b.year)
      .map(({ year, count, papers }): YearCount => {
        if (papers === null) return { year, papers: count };
        const earlier = [...papers].flatMap(
          (paper) => lastYear.get(paper) ?? [],
        );
        for (const paper of papers) lastYear.set(paper, year);
        return { year, papers: count, ...(earlier.length > 0 && { earlier }) };
      }),
  } satisfies SearchValues;
});

const typeValues = Effect.fnUntraced(function* (reads: Reads) {
  const groups = yield* papersByValue(reads, "itemType");
  return {
    key: "type",
    values: groups
      .flatMap(({ value, count }) =>
        typeof value === "string" ? [{ value, papers: count }] : [],
      )
      .toSorted((a, b) => b.papers - a.papers),
  } satisfies SearchValues;
});

const colorValues = Effect.fnUntraced(function* (reads: Reads) {
  const tally = new Tally();
  yield* readAnnotations(reads, ["colorName"], ({ values }, paper) =>
    tally.add(paper, texts(values.colorName)),
  );
  return { key: "color", values: tally.values } satisfies SearchValues;
});

const SEPARATOR = "/";

/** The ends of a path, the shortest first: a search finds a collection by each of them. */
const pathEnds = (path: string): readonly string[] => {
  const parts = searchFold(path).split(SEPARATOR);
  return parts.map((_, at) => parts.slice(-at - 1).join(SEPARATOR));
};

/** A collection counts the papers of its subcollections too. */
const collectionValues = Effect.fnUntraced(function* ({
  papers,
  libraries,
}: Reads) {
  const paths = new Map<string, readonly string[]>();
  for (const library of libraries)
    for (const path of (yield* readCollectionPaths(library)).values())
      paths.set(path.join(SEPARATOR), path);
  const members = new Map<string, Set<string>>();
  for (const path of paths.keys()) members.set(path, new Set());
  yield* eachRow(
    ITEMS,
    { ...papers, fields: ["collections"] },
    ({ values }, { paper }) => {
      for (const path of texts(values.collections)) {
        const parts = paths.get(path) ?? [];
        for (const depth of parts.keys())
          members.get(parts.slice(0, depth + 1).join(SEPARATOR))?.add(paper);
      }
    },
  );
  const byEnd = new Map<string, string[]>();
  for (const path of paths.keys())
    for (const end of new Set(pathEnds(path)))
      byEnd.set(end, [...(byEnd.get(end) ?? []), path]);
  const collections = Array.from(paths, ([joined, path]): CollectionCount => {
    const parts = joined.split(SEPARATOR);
    const ends = pathEnds(joined);
    const only = ends.findIndex((end) => byEnd.get(end)?.length === 1);
    const length = only === -1 ? parts.length : only + 1;
    const found = byEnd.get(ends[length - 1] ?? "") ?? [joined];
    return {
      path,
      value: parts.slice(-length).join(SEPARATOR),
      papers: new Set(found.flatMap((each) => [...(members.get(each) ?? [])]))
        .size,
    };
  });
  return { key: "collection", collections } satisfies SearchValues;
});

const PAPER_FIELDS = ["title", "creatorLine", "date.year", "citationKey"];

type PaperFacts = Pick<
  PaperCount,
  "title" | "creators" | "year" | "citationKey"
>;

const paperFacts = Effect.fnUntraced(function* (libraries: Libraries) {
  const facts = new Map<string, PaperFacts>();
  yield* eachRow(
    ITEMS,
    { libraries, fields: PAPER_FIELDS },
    ({ indexedKey, values }) => {
      const { title, citationKey, "date.year": year } = values;
      facts.set(indexedKey, {
        title: typeof title === "string" ? title : "",
        creators: creatorLineOf(values.creatorLine),
        year: typeof year === "number" ? year : null,
        citationKey:
          typeof citationKey === "string" && citationKey !== ""
            ? citationKey
            : null,
      });
    },
  );
  return facts;
});

const OTHER_END = { citing: "cited", cited: "citing" } as const;

const citedPaperValues = (
  key: "cites" | "citedby",
  direction: CitationsRequest["direction"],
) =>
  Effect.fnUntraced(function* (reads: Reads) {
    const { libraries, typed } = reads;
    const port = yield* ItemQuerySearch;
    const citations = (request: Omit<CitationsRequest, "libraryIDs">) =>
      port
        ? port.citations({
            ...request,
            libraryIDs: libraries.map(({ libraryID }) => libraryID),
          })
        : Effect.succeed(noCitations(NO_PDF_TEXT));

    const rest = yield* itemKeys(reads);
    const { papers: found, state } = yield* citations({
      direction: OTHER_END[direction],
      papers: [...rest],
    });
    const offered: (readonly string[])[] = [];
    const seen = new Set<string>();
    for (const items of [...found.values()].flat()) {
      if (!items.some((item) => seen.has(item))) offered.push(items);
      for (const item of items) seen.add(item);
    }

    const facts = yield* paperFacts(libraries);
    const withCitationKey = Map.groupBy(facts.keys(), (item) =>
      searchFold(facts.get(item)!.citationKey ?? ""),
    );
    const named = offered.map((items) => {
      for (const item of items) {
        const { citationKey } = facts.get(item)!;
        if (citationKey === null || !canWrite(citationKey)) continue;
        const own = withCitationKey.get(searchFold(citationKey))!;
        if (own.every((other) => items.includes(other)))
          return { value: citationKey, item, own };
      }
      const item = items[0]!;
      return { value: item, item, own: [item] };
    });
    const { papers: back } = yield* citations({
      direction,
      papers: named.flatMap(({ own }) => own),
    });
    const paperOf = paperOfItems([...back.values()].flat());
    const values = named.map(({ value, item, own }): PaperCount => {
      const left = own
        .flatMap((each) => back.get(each) ?? [])
        .flat()
        .filter((each) => rest.has(each));
      const papers = new Set(left.map((each) => paperOf.get(each))).size;
      return { ...facts.get(item)!, value, papers };
    });
    const fitting = narrow(values, typed, paperTexts);
    return {
      key,
      values: fitting.slice(0, VALUES_LIMIT),
      cut: fitting.length > VALUES_LIMIT,
      state,
    } satisfies SearchValues;
  });

const READERS = {
  tag: tagValues,
  author: authorValues,
  year: yearValues,
  type: typeValues,
  collection: collectionValues,
  color: colorValues,
  cites: citedPaperValues("cites", "citing"),
  citedby: citedPaperValues("citedby", "cited"),
} as const;

/** The values of a key in the papers that the rest of a search leaves, each with the papers that the search gives when the value joins it. */
export const readSearchValues = Effect.fnUntraced(function* (
  { key, search, searchKinds, typed }: SearchValuesRequest,
  libraries: Libraries,
) {
  const rest = readRest(search);
  const annotations =
    !rest.words || (searchKinds?.includes("annotation") ?? true);
  const request = {
    libraries,
    ...(rest.text !== null && { search: rest.text }),
  };
  const read: (typeof READERS)[typeof key] = READERS[key];
  return yield* read({
    rest,
    libraries,
    typed,
    papers: {
      ...request,
      ...(rest.words && searchKinds && { searchKinds }),
    },
    annotations: annotations
      ? {
          ...request,
          ...(rest.words && { searchKinds: ["annotation"] as const }),
        }
      : null,
  });
});
