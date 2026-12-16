import type {
  OracleCondition,
  OracleGroup,
} from "#__fixtures__/item-query/search-condition-oracle.ts";
import type { OracleUnit } from "#__fixtures__/item-query/search-oracle.ts";
import { Effect } from "effect";

import type { ItemQueryRequest, QueryDataset } from "@zotlit/item-query";
import { ANNOTATIONS, ATTACHMENTS, ITEMS } from "@zotlit/item-query";
import { ITEM_TYPES } from "@zotlit/zotero-types/item-types";

function withGroups(terms: readonly string[], next: () => number): string {
  const parts: string[] = [];
  for (const term of terms)
    if (parts.length > 0 && next() < 0.35)
      parts.push(`${parts.pop()!} OR ${term}`);
    else parts.push(term);
  return parts
    .map((part) => (part.includes(" OR ") && next() < 0.4 ? `(${part})` : part))
    .join(" ");
}
const SEED = 0x5e_a7_c4;
export const SEARCHES = 2000;

export type FilterRequest = Pick<ItemQueryRequest, "filter" | "formulas" | "context">;

interface ScenarioRequests {
  readonly request: Omit<ItemQueryRequest, "libraries">;
  readonly dataset?: QueryDataset;
  readonly now?: string;
}

const fixturesOfItemQuery = (name: string) =>
  new URL(
    `src/__fixtures__/${name}`,
    import.meta.resolve("@zotlit/item-query/package.json"),
  ).href;

export const scenarioFilters = Effect.promise(async () => {
  const [items, relations, annotations, attachments] = await Promise.all([
    import(fixturesOfItemQuery("scenario-queries.ts")) as Promise<{
      SCENARIO_QUERIES: readonly ScenarioRequests[];
    }>,
    import(fixturesOfItemQuery("relation-scenario-queries.ts")) as Promise<{
      RELATION_SCENARIO_QUERIES: readonly ScenarioRequests[];
    }>,
    import(fixturesOfItemQuery("annotation-scenario-queries.ts")) as Promise<{
      ANNOTATION_SCENARIO_QUERIES: readonly ScenarioRequests["request"][];
    }>,
    import(fixturesOfItemQuery("attachment-scenario-queries.ts")) as Promise<{
      ATTACHMENT_SCENARIO_QUERIES: readonly ScenarioRequests["request"][];
    }>,
  ]);
  type Request = ScenarioRequests["request"];
  const withRelations: Readonly<
    Record<QueryDataset["id"], (related: readonly Request[]) => Request[]>
  > = {
    items: (related) => [
      ...items.SCENARIO_QUERIES.filter((query) => query.now === undefined).map(
        ({ request }) => request,
      ),
      ...related,
    ],
    annotations: (related) => [
      ...related,
      ...annotations.ANNOTATION_SCENARIO_QUERIES,
    ],
    attachments: (related) => [
      ...related,
      ...attachments.ATTACHMENT_SCENARIO_QUERIES,
    ],
  };
  const of = (dataset: QueryDataset) =>
    withRelations[dataset.id](
      relations.RELATION_SCENARIO_QUERIES.filter(
        (query) => query.dataset!.id === dataset.id,
      ).map(({ request }) => request),
    );
  return new Map(
    [ITEMS, ANNOTATIONS, ATTACHMENTS].map((dataset) => {
      const filters = new Map<string, FilterRequest>();
      for (const request of of(dataset))
        if (request.filter !== undefined)
          filters.set(
            JSON.stringify([request.filter, request.context ?? null]),
            {
              filter: request.filter,
              ...(request.formulas && { formulas: request.formulas }),
              ...(request.context && { context: request.context }),
            },
          );
      return [dataset, [...filters.values()]] as const;
    }),
  );
});

export function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d_2b_79_f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const HAN = /\p{sc=Han}+/gu;

export function searchStrings(
  units: readonly OracleUnit[],
  tokens: (text: string) => readonly string[],
) {
  const next = random(SEED);
  const pick = <A>(from: readonly A[]): A =>
    from[Math.floor(next() * from.length)]!;
  const vocabulary = (texts: readonly string[]) => {
    const runs = texts.map((text) =>
      text
        .replaceAll('"', "")
        .split(/\s+/)
        .filter((word) => word !== ""),
    );
    const folded = [...new Set(texts.flatMap((text) => tokens(text)))].filter(
      (token) => !/\p{sc=Han}/u.test(token),
    );
    return {
      runs: runs.filter((run) => run.length >= 2),
      words: [...new Set(runs.flat())],
      folded,
      long: folded.filter((token) => Array.from(token).length >= 6),
      han: texts.flatMap((text) =>
        Array.from(text.matchAll(HAN), ([run]) => run),
      ),
    };
  };
  const unitTexts = units
    .map((unit) => Object.values(unit.texts).filter((text) => text !== ""))
    .filter((texts) => texts.length > 0);
  const every = vocabulary(unitTexts.flat());
  const fourOfLonger = every.folded.filter(
    (token) =>
      token.length === 4 &&
      every.folded.some((other) => other.length > 4 && other.startsWith(token)),
  );
  type Vocabulary = ReturnType<typeof vocabulary>;
  const terms: readonly ((from: Vocabulary) => string | null)[] = [
    (from) => (from.words.length > 0 ? pick(from.words) : null),
    (from) => (from.folded.length > 0 ? pick(from.folded) : null),
    (from) => {
      if (from.long.length === 0) return null;
      const token = Array.from(pick(from.long));
      return token
        .slice(0, 5 + Math.floor(next() * (token.length - 5)))
        .join("");
    },
    (from) => {
      if (from.folded.length === 0) return null;
      const token = Array.from(pick(from.folded));
      return token
        .slice(0, 1 + Math.floor(next() * Math.min(4, token.length)))
        .join("");
    },
    (from) => {
      if (from.runs.length === 0) return null;
      const run = pick(from.runs);
      const start = Math.floor(next() * (run.length - 1));
      return `"${run.slice(start, start + 2 + Math.floor(next() * 2)).join(" ")}"`;
    },
    () => `-${pick(every.folded)}`,
    (from) => {
      if (from.han.length === 0) return null;
      const run = Array.from(pick(from.han));
      const start = Math.floor(next() * run.length);
      return run.slice(start, start + 1 + Math.floor(next() * 4)).join("");
    },
    () => pick(fourOfLonger),
    () => pick(["zzqx", "quillon", "méthode"]),
  ];
  return Array.from({ length: SEARCHES }, () => {
    const from = next() < 0.6 ? vocabulary(pick(unitTexts)) : every;
    const count = 1 + Math.floor(next() * next() * 5);
    const search: string[] = [];
    while (search.length < count) {
      const term = pick(terms)(from);
      if (term !== null) search.push(term);
    }
    return { search: withGroups(search, next), draw: next() };
  });
}

export const CONDITION_SEARCHES = 1000;

export const MARKED = `
  update itemAnnotations set color = '#ff6666' where itemID in (select itemID from items where key = 'ANN2HGHT');
  update itemAnnotations set color = '#ff6666' where itemID in (select itemID from items where key = 'ANN2GRUP');
  update itemAnnotations set color = '#5fb236' where itemID in (select itemID from items where key = 'ANN2NOTE');
  insert into tags (name) values ('theory');
  insert into itemTags (itemID, tagID, type)
    select itemID, (select tagID from tags where name = 'theory'), 0 from items where key in ('ANN2HGHT', 'BK2MNTH2', 'ANN2CJK2');`;

export const conditionValues = (): Readonly<
  Record<OracleCondition["key"], readonly string[]>
> => ({
  tag: [
    "to-read",
    "TO-READ",
    "methods",
    "method",
    "tie",
    "Eclair",
    "THEORY",
    "group-only",
    "attachment-method",
    "nowhere",
  ],
  author: [
    "lovelace",
    "Ada Lovelace",
    "Lovelace Ada",
    "hopper",
    "grace",
    "World Health",
    "turing",
    "unal",
    "zoe",
    "same sam",
    "lov",
    "nobody",
  ],
  year: [
    "2018",
    "2019",
    "2020",
    "2021",
    "2022",
    "2024",
    "2019..2021",
    "2021..2019",
    "2022..",
    "..2019",
    "1990",
  ],
  type: [
    "journalArticle",
    "book",
    "JOURNAL-ARTICLE",
    ...["bookSection", "report", "conferencePaper"].flatMap((name) => {
      const type = ITEM_TYPES.find((entry) => entry.name === name)!;
      return [name, ...Object.values(type.labels)];
    }),
    "novel",
  ],
  collection: [
    "methods",
    "Thesis/Methods",
    "teaching/METHODS",
    "thesis",
    "Teaching",
    "old",
    "archive",
    "nowhere",
  ],
  color: [
    "yellow",
    "red",
    "green",
    "#123456",
    "#FFD400",
    "#ff6666",
    "blue",
    "pink",
  ],
});

export const ONE_OF = new Set<OracleCondition["key"]>(["year", "type", "color"]);

interface ConditionSearch {
  readonly search: string;
  readonly words: string;
  readonly conditions: readonly OracleGroup[];
  readonly draw: number;
}

export function conditionSearches(
  wordSearches: readonly string[],
  annotationWords: readonly (readonly string[])[],
  values: Readonly<Record<OracleCondition["key"], readonly string[]>>,
): ConditionSearch[] {
  const next = random(SEED + 1);
  const pick = <A>(from: readonly A[]): A =>
    from[Math.floor(next() * from.length)]!;
  const keys = Object.keys(values) as OracleCondition["key"][];
  return Array.from({ length: CONDITION_SEARCHES }, () => {
    const conditions: OracleCondition[][] = [];
    const tokens: string[] = [];
    const count = 1 + Math.floor(next() * next() * 3);
    for (let index = 0; index < count; index++) {
      const key = pick(keys);
      const written = () =>
        `${pick([key, key.toUpperCase(), key[0]!.toUpperCase() + key.slice(1)])}${next() < 0.1 ? "：" : ":"}`;
      const quoted = (text: string) => (/\s/u.test(text) ? `"${text}"` : text);
      if (next() < 0.3) {
        const either = Array.from({ length: 2 + Math.floor(next() * 2) }, () =>
          pick(values[key]),
        );
        conditions.push(
          either.map((value) => ({ key, value, excluded: false })),
        );
        const joined = either
          .map((value) => `${written()}${quoted(value)}`)
          .join(" OR ");
        tokens.push(next() < 0.4 ? `(${joined})` : joined);
        continue;
      }
      const excluded = next() < 0.3;
      const listed =
        ONE_OF.has(key) && next() < 0.25
          ? [pick(values[key]), pick(values[key])]
          : [pick(values[key])];
      const listedConditions = listed.map((value) => ({
        key,
        value,
        excluded,
      }));
      if (excluded)
        conditions.push(...listedConditions.map((condition) => [condition]));
      else conditions.push(listedConditions);
      tokens.push(
        `${excluded ? "-" : ""}${written()}${quoted(listed.join(pick([",", "，"])))}`,
      );
    }
    const onMatch = conditions.some(
      ([condition]) => condition!.key === "color" || condition!.key === "tag",
    );
    const own = pick(annotationWords);
    const words =
      onMatch && own.length > 0 && next() < 0.6
        ? withGroups([pick(own), ...(next() < 0.4 ? [pick(own)] : [])], next)
        : next() < 0.7
          ? pick(wordSearches)
          : "";
    const parts = next() < 0.5 ? [words, ...tokens] : [...tokens, words];
    return {
      search: parts.filter((part) => part !== "").join(" "),
      words,
      conditions,
      draw: next(),
    };
  });
}

