import type { DatabaseSync } from "node:sqlite";

import { regex } from "@zotlit/config/regex";
import { annotationColorToName, parseItemDate } from "@zotlit/db";
import { searchFold } from "@zotlit/shared/search-fold";
import { ITEM_TYPES } from "@zotlit/zotero-types/item-types";

import type { OracleDataset, OracleUnit } from "./search-oracle.ts";

/** A condition of a search string with one value, as ADR 0138 writes it. */
export interface OracleCondition {
  readonly key: "tag" | "author" | "year" | "type" | "collection" | "color";
  readonly value: string;
  readonly excluded: boolean;
}

interface Paper {
  readonly type: string;
  readonly year: number | null;
  readonly names: readonly (readonly string[])[];
  readonly tags: ReadonlySet<string>;
  readonly paths: readonly string[];
}

interface Annotation {
  readonly attachmentID: number;
  /** The top-level item of the annotation: the parent of its attachment, or the attachment. */
  readonly itemID: number;
  readonly color: string | null;
  readonly tags: ReadonlySet<string>;
}

export interface ConditionFacts {
  readonly papers: ReadonlyMap<number, Paper>;
  readonly annotations: ReadonlyMap<number, Annotation>;
  readonly parents: ReadonlyMap<number, number | null>;
  readonly tagNames: readonly string[];
  readonly collectionPaths: readonly string[];
}

const NAME_PARTS = /[^\p{L}\p{M}\p{N}]+/u;
const CJK = /^[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Hangul}]+$/u;
const HEX = regex("^#?(?<hex>[0-9a-f]{6})$", "u");
const ONE_YEAR = regex("^(?<year>\\d+)$", "u");
const YEAR_SPAN = regex("^(?<from>\\d+)?\\.\\.(?<to>\\d+)?$", "u");
const fold = (text: string) => searchFold(text);
const typeKey = (text: string) => fold(text).replaceAll(/[\s-]/gu, "");

export function readConditionFacts(sqlite: DatabaseSync): ConditionFacts {
  const all = <T>(text: string) => sqlite.prepare(text).all() as T[];
  const trashed = new Set(
    all<{ itemID: number }>("select itemID from deletedItems").map(({ itemID }) => itemID),
  );
  const tagsOf = Map.groupBy(
    all<{ itemID: number; name: string }>(
      "select it.itemID, t.name from itemTags as it join tags as t on t.tagID = it.tagID",
    ),
    ({ itemID }) => itemID,
  );
  const tagSet = (itemID: number) => new Set((tagsOf.get(itemID) ?? []).map(({ name }) => name));
  const collections = all<{
    collectionID: number;
    name: string;
    parent: number | null;
    trashed: number;
  }>(
    `select collectionID, collectionName as name, parentCollectionID as parent,
      collectionID in (select collectionID from deletedCollections) as trashed from collections`,
  );
  const byID = new Map(collections.map((collection) => [collection.collectionID, collection]));
  const lineage = (collectionID: number): (typeof collections)[number][] => {
    const chain = [];
    for (let at = byID.get(collectionID); at; at = at.parent === null ? undefined : byID.get(at.parent))
      chain.unshift(at);
    return chain;
  };
  const livePaths = new Map<number, string[]>();
  for (const { collectionID } of collections) {
    const chain = lineage(collectionID);
    if (chain.some((collection) => collection.trashed === 1)) continue;
    livePaths.set(
      collectionID,
      chain.map((_, end) => chain.slice(0, end + 1).map(({ name }) => fold(name)).join("/")),
    );
  }
  const pathsOf = Map.groupBy(
    all<{ itemID: number; collectionID: number }>("select itemID, collectionID from collectionItems"),
    ({ itemID }) => itemID,
  );
  const namesOf = Map.groupBy(
    all<{ itemID: number; firstName: string; lastName: string; fieldMode: number }>(
      "select ic.itemID, c.firstName, c.lastName, c.fieldMode from itemCreators as ic join creators as c on c.creatorID = ic.creatorID",
    ),
    ({ itemID }) => itemID,
  );
  const dates = new Map(
    all<{ itemID: number; value: string }>(
      `select d.itemID, v.value from itemData as d join itemDataValues as v on v.valueID = d.valueID
        join fieldsCombined as f on f.fieldID = d.fieldID where f.fieldName = 'date'`,
    ).map(({ itemID, value }) => [itemID, value]),
  );
  const papers = new Map<number, Paper>();
  for (const { itemID, type } of all<{ itemID: number; type: string }>(
    `select i.itemID, t.typeName as type from items as i join itemTypesCombined as t on t.itemTypeID = i.itemTypeID
      where t.typeName not in ('note', 'annotation')`,
  )) {
    const date = dates.get(itemID);
    const parsed = date === undefined ? null : parseItemDate(date);
    papers.set(itemID, {
      type,
      year: parsed !== null && parsed.kind !== "text" ? parsed.year : null,
      names: (namesOf.get(itemID) ?? []).map(({ firstName, lastName, fieldMode }) =>
        fieldMode === 1 ? [fold(lastName)] : [fold(firstName), fold(lastName)].filter((part) => part !== ""),
      ),
      tags: tagSet(itemID),
      paths: (pathsOf.get(itemID) ?? []).flatMap(({ collectionID }) => livePaths.get(collectionID) ?? []),
    });
  }
  const parents = new Map(
    all<{ itemID: number; parentItemID: number | null }>("select itemID, parentItemID from itemAttachments").map(
      ({ itemID, parentItemID }) => [itemID, parentItemID],
    ),
  );
  const annotations = new Map<number, Annotation>();
  for (const { itemID, attachmentID, color } of all<{
    itemID: number;
    attachmentID: number;
    color: string | null;
  }>("select itemID, parentItemID as attachmentID, color from itemAnnotations")) {
    if ([itemID, attachmentID].some((id) => trashed.has(id))) continue;
    annotations.set(itemID, {
      attachmentID,
      itemID: parents.get(attachmentID) ?? attachmentID,
      color: color?.toLowerCase() ?? null,
      tags: tagSet(itemID),
    });
  }
  return {
    papers,
    annotations,
    parents,
    tagNames: [...new Set(all<{ name: string }>("select name from tags").map(({ name }) => name))],
    collectionPaths: [...new Set([...livePaths.values()].flat())],
  };
}

const sameTag = (tags: ReadonlySet<string>, value: string) =>
  [...tags].some((tag) => fold(tag) === fold(value));

function yearSpan(value: string): readonly [number, number] | null {
  const one = ONE_YEAR.exec(value)?.groups.year;
  if (one !== undefined) return [Number(one), Number(one)];
  const span = YEAR_SPAN.exec(value)?.groups;
  if (!span || (span.from === undefined && span.to === undefined)) return null;
  const from = span.from === undefined ? -Infinity : Number(span.from);
  const to = span.to === undefined ? Infinity : Number(span.to);
  return from <= to ? [from, to] : [to, from];
}

function paperHolds({ key, value }: OracleCondition, paper: Paper | undefined): boolean {
  if (paper === undefined) return false;
  const folded = fold(value);
  switch (key) {
    case "tag":
      return sameTag(paper.tags, value);
    case "collection":
      return paper.paths.some((path) => path === folded || path.endsWith(`/${folded}`));
    case "type": {
      const typed = typeKey(value);
      const type = ITEM_TYPES.find(({ name }) => name === paper.type);
      return (
        type !== undefined &&
        [type.name, ...Object.values(type.labels)].some((text) => typeKey(text) === typed)
      );
    }
    case "year": {
      const span = yearSpan(folded);
      return span !== null && paper.year !== null && paper.year >= span[0] && paper.year <= span[1];
    }
    case "author": {
      const words = folded.split(NAME_PARTS).filter((word) => word !== "");
      return paper.names.some((parts) => {
        const nameWords = parts.join(" ").split(NAME_PARTS);
        if ((words.length > 0 ? words : [folded]).every((word) => nameWords.includes(word))) return true;
        return CJK.test(folded) && (parts.join("") === folded || parts.toReversed().join("") === folded);
      });
    }
    case "color":
      return false;
  }
}

function colorHolds(value: string, color: string | null): boolean {
  if (color === null) return false;
  const hex = HEX.exec(fold(value))?.groups.hex;
  return hex === undefined ? annotationColorToName(color) === fold(value) : color === `#${hex}`;
}

/** ADR 0138 point 6: year, type and color mean one of them; tag, author and collection all of them; each excluded value is excluded. */
function together(
  conditions: readonly OracleCondition[],
  holds: (condition: OracleCondition) => boolean,
): boolean {
  const positive = Map.groupBy(
    conditions.filter(({ excluded }) => !excluded),
    ({ key }) => key,
  );
  return (
    [...positive].every(([key, group]) =>
      key === "year" || key === "type" || key === "color" ? group.some(holds) : group.every(holds),
    ) && conditions.filter(({ excluded }) => excluded).every((condition) => !holds(condition))
  );
}

const ON_ANNOTATION = new Set<OracleCondition["key"]>(["color", "tag"]);

export interface ConditionModel {
  /** The row passes the conditions on the row. */
  readonly row: (itemID: number) => boolean;
  /** A unit that matched the words passes the conditions on the match. */
  readonly unit: (unit: OracleUnit) => boolean;
}

interface Place {
  /** The row is the annotation, or the paper or attachment that holds annotations. */
  readonly row: "annotation" | "holder";
  readonly paper: (facts: ConditionFacts, itemID: number) => Paper | undefined;
  readonly owns: (annotation: Annotation, itemID: number) => boolean;
}

const PLACES: Readonly<Record<OracleDataset, Place>> = {
  items: {
    row: "holder",
    paper: (facts, itemID) => facts.papers.get(itemID),
    owns: (annotation, itemID) => annotation.itemID === itemID,
  },
  attachments: {
    row: "holder",
    paper: (facts, itemID) => facts.papers.get(facts.parents.get(itemID) ?? -1),
    owns: (annotation, itemID) => annotation.attachmentID === itemID,
  },
  annotations: {
    row: "annotation",
    paper: (facts, itemID) => facts.papers.get(facts.annotations.get(itemID)?.itemID ?? -1),
    owns: (_, itemID) => itemID === -1,
  },
};

export interface ModelSearch {
  readonly dataset: OracleDataset;
  readonly conditions: readonly OracleCondition[];
  readonly words: boolean;
}

/** ADR 0138 point 7, by its text. */
export function conditionModel(
  facts: ConditionFacts,
  { dataset, conditions, words }: ModelSearch,
): ConditionModel {
  const place = PLACES[dataset];
  const annotationHolds = (annotation: Annotation) => (condition: OracleCondition) =>
    condition.key === "color"
      ? colorHolds(condition.value, annotation.color)
      : condition.key === "tag"
        ? sameTag(annotation.tags, condition.value) || paperHolds(condition, facts.papers.get(annotation.itemID))
        : paperHolds(condition, facts.papers.get(annotation.itemID));
  if (place.row === "annotation")
    return {
      row: (itemID) => {
        const annotation = facts.annotations.get(itemID);
        return annotation !== undefined && together(conditions, annotationHolds(annotation));
      },
      unit: () => true,
    };
  const onPaper = conditions.filter(({ key }) => !ON_ANNOTATION.has(key));
  const onAnnotation = conditions.filter(({ key }) => ON_ANNOTATION.has(key));
  const paperRow = (itemID: number) => {
    const paper = place.paper(facts, itemID);
    return together(onPaper, (condition) => paperHolds(condition, paper));
  };
  if (words)
    return {
      row: paperRow,
      unit: (unit) => {
        const annotation = unit.kind === "annotation" ? facts.annotations.get(unit.itemID) : undefined;
        const paper = facts.papers.get(unit.paperID ?? -1);
        return together(onAnnotation, (condition) =>
          condition.key === "color"
            ? colorHolds(condition.value, annotation?.color ?? null)
            : (annotation !== undefined && sameTag(annotation.tags, condition.value)) ||
              paperHolds(condition, paper),
        );
      },
    };
  return {
    row: (itemID) => {
      if (!paperRow(itemID)) return false;
      const paper = place.paper(facts, itemID);
      const own = [...facts.annotations.values()].filter((annotation) => place.owns(annotation, itemID));
      const positive = onAnnotation.filter(({ excluded }) => !excluded);
      const one = (wanted: readonly OracleCondition[]) => {
        const colors = wanted.filter(({ key }) => key === "color");
        const tags = wanted.filter(({ key }) => key === "tag");
        const onOne = own.some(
          (annotation) =>
            (colors.length === 0 || colors.some((color) => colorHolds(color.value, annotation.color))) &&
            tags.every((tag) => sameTag(annotation.tags, tag.value) || paperHolds(tag, paper)),
        );
        return colors.length === 0 ? tags.every((tag) => paperHolds(tag, paper)) || onOne : onOne;
      };
      return (
        (positive.length === 0 || one(positive)) &&
        onAnnotation
          .filter(({ excluded }) => excluded)
          .every((condition) => !one([{ ...condition, excluded: false }]))
      );
    },
    unit: () => true,
  };
}

/** ADR 0138 point 5: a tag, a collection, a type or a color name that no Target Library has. */
export function isUnknown(facts: ConditionFacts, { key, value }: OracleCondition): boolean {
  const folded = fold(value);
  switch (key) {
    case "tag":
      return !facts.tagNames.some((name) => fold(name) === folded);
    case "collection":
      return !facts.collectionPaths.some((path) => path === folded || path.endsWith(`/${folded}`));
    case "type":
      return !ITEM_TYPES.some((type) =>
        [type.name, ...Object.values(type.labels)].some((text) => typeKey(text) === typeKey(value)),
      );
    case "color":
      return !HEX.test(folded) && !["yellow", "red", "green", "blue", "purple", "magenta", "orange", "gray", "plum"].includes(folded);
    default:
      return false;
  }
}
