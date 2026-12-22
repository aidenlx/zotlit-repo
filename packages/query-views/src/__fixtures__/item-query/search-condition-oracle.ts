import type { DatabaseSync } from "node:sqlite";

import { regex } from "@zotlit/config/regex";
import { annotationColorToName, parseItemDate } from "@zotlit/db/domain";
import { searchFold } from "@zotlit/shared/search-fold";
import { ITEM_TYPES } from "@zotlit/zotero-types/item-types";

import type { OracleDataset, OracleUnit } from "./search-oracle.ts";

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
  readonly paperID: number;
  readonly color: string | null;
  readonly tags: ReadonlySet<string>;
}

export interface ConditionFacts {
  readonly papers: ReadonlyMap<number, Paper>;
  readonly annotations: ReadonlyMap<number, Annotation>;
  readonly parents: ReadonlyMap<number, number | null>;
  readonly attachmentTags: ReadonlyMap<number, ReadonlySet<string>>;
  readonly noteTags: ReadonlyMap<number, ReadonlySet<string>>;
  readonly tagNames: readonly string[];
  readonly collectionPaths: readonly string[];
  readonly trashed: ReadonlySet<number>;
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
  const attachmentTags = new Map(
    [...parents.keys()]
      .filter((itemID) => !trashed.has(itemID))
      .map((itemID) => [itemID, tagSet(itemID)]),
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
      paperID: parents.get(attachmentID) ?? attachmentID,
      color,
      tags: tagSet(itemID),
    });
  }
  const noteTags = new Map(
    all<{ itemID: number }>("select itemID from itemNotes where parentItemID is not null").map(
      ({ itemID }) => [itemID, tagSet(itemID)],
    ),
  );
  return {
    papers,
    annotations,
    parents,
    attachmentTags,
    noteTags,
    tagNames: [...new Set(all<{ name: string }>("select name from tags").map(({ name }) => name))],
    collectionPaths: [...new Set([...livePaths.values()].flat())],
    trashed,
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

const MEANS_ONE_OF = new Set<OracleCondition["key"]>(["year", "type", "color"]);

export type OracleGroup = readonly OracleCondition[];

const keyOf = ([first]: OracleGroup) => first!.key;
const isExcluded = ([first]: OracleGroup) => first!.excluded;

function allHold(groups: readonly OracleGroup[], holds: (condition: OracleCondition) => boolean): boolean {
  const positive = Map.groupBy(
    groups.filter((group) => !isExcluded(group)),
    keyOf,
  );
  return (
    [...positive].every(([key, together]) =>
      MEANS_ONE_OF.has(key) ? together.flat().some(holds) : together.every((group) => group.some(holds)),
    ) &&
    groups
      .filter(isExcluded)
      .flat()
      .every((condition) => !holds(condition))
  );
}

const ON_ANNOTATION = new Set<OracleCondition["key"]>(["color", "tag"]);

export interface ConditionModel {
  readonly row: (itemID: number) => boolean;
  readonly unit: (unit: OracleUnit) => boolean;
}

interface Place {
  readonly row: "annotation" | "holder";
  readonly paper: (facts: ConditionFacts, itemID: number) => Paper | undefined;
  readonly owns: (annotation: Annotation, itemID: number) => boolean;
  readonly attachments: (facts: ConditionFacts, itemID: number) => readonly number[];
}

const PLACES: Readonly<Record<OracleDataset, Place>> = {
  items: {
    row: "holder",
    paper: (facts, itemID) => facts.papers.get(itemID),
    owns: (annotation, itemID) => annotation.paperID === itemID,
    attachments: (facts, itemID) =>
      [...facts.attachmentTags.keys()].filter((attachmentID) => facts.parents.get(attachmentID) === itemID),
  },
  attachments: {
    row: "holder",
    paper: (facts, itemID) => facts.papers.get(facts.parents.get(itemID) ?? -1),
    owns: (annotation, itemID) => annotation.attachmentID === itemID,
    attachments: (_, itemID) => [itemID],
  },
  annotations: {
    row: "annotation",
    paper: (facts, itemID) => facts.papers.get(facts.annotations.get(itemID)?.paperID ?? -1),
    owns: (_, itemID) => itemID === -1,
    attachments: (facts, itemID) => {
      const annotation = facts.annotations.get(itemID);
      return annotation ? [annotation.attachmentID] : [];
    },
  },
};

export interface ModelSearch {
  readonly dataset: OracleDataset;
  readonly conditions: readonly OracleGroup[];
  readonly words: boolean;
}

export function conditionModel(
  facts: ConditionFacts,
  { dataset, conditions, words }: ModelSearch,
): ConditionModel {
  const place = PLACES[dataset];
  const attachmentHas = (attachmentID: number, value: string) =>
    sameTag(facts.attachmentTags.get(attachmentID) ?? new Set(), value);
  const lineOfAnnotationHas = (annotation: Annotation, tag: OracleCondition) =>
    sameTag(annotation.tags, tag.value) ||
    attachmentHas(annotation.attachmentID, tag.value) ||
    paperHolds(tag, facts.papers.get(annotation.paperID));
  const annotationHolds = (annotation: Annotation) => (condition: OracleCondition) =>
    condition.key === "color"
      ? colorHolds(condition.value, annotation.color)
      : condition.key === "tag"
        ? lineOfAnnotationHas(annotation, condition)
        : paperHolds(condition, facts.papers.get(annotation.paperID));
  if (place.row === "annotation")
    return {
      row: (itemID) => {
        const annotation = facts.annotations.get(itemID);
        return annotation !== undefined && allHold(conditions, annotationHolds(annotation));
      },
      unit: () => true,
    };
  const onPaper = conditions.filter((group) => !ON_ANNOTATION.has(keyOf(group)));
  const onAnnotation = conditions.filter((group) => ON_ANNOTATION.has(keyOf(group)));
  const paperRow = (itemID: number) => {
    const paper = place.paper(facts, itemID);
    return allHold(onPaper, (condition) => paperHolds(condition, paper));
  };
  if (words)
    return {
      row: paperRow,
      unit: (unit) => {
        const annotation = unit.kind === "annotation" ? facts.annotations.get(unit.itemID) : undefined;
        const paper = facts.papers.get(unit.paperID ?? -1);
        return allHold(onAnnotation, (condition) =>
          condition.key === "color"
            ? colorHolds(condition.value, annotation?.color ?? null)
            : annotation !== undefined
              ? lineOfAnnotationHas(annotation, condition)
              : paperHolds(condition, paper) ||
                (unit.kind === "note" &&
                  condition.key === "tag" &&
                  sameTag(facts.noteTags.get(unit.itemID) ?? new Set(), condition.value)),
        );
      },
    };
  return {
    row: (itemID) => {
      if (!paperRow(itemID)) return false;
      const paper = place.paper(facts, itemID);
      const own = [...facts.annotations.values()].filter((annotation) => place.owns(annotation, itemID));
      const attachments = place.attachments(facts, itemID);
      const lineHas = (tag: OracleCondition) =>
        paperHolds(tag, paper) ||
        attachments.some((attachmentID) => attachmentHas(attachmentID, tag.value)) ||
        own.some((annotation) => sameTag(annotation.tags, tag.value));
      const anyColor = (colors: readonly OracleCondition[]) =>
        own.some((annotation) => colors.some((color) => colorHolds(color.value, annotation.color)));
      const positive = onAnnotation.filter((group) => !isExcluded(group));
      const colors = positive.filter((group) => keyOf(group) === "color").flat();
      const tags = positive.filter((group) => keyOf(group) === "tag");
      const together =
        colors.length > 0 && tags.length > 0
          ? own.some(
              (annotation) =>
                colors.some((color) => colorHolds(color.value, annotation.color)) &&
                tags.every((group) => group.some((tag) => lineOfAnnotationHas(annotation, tag))),
            )
          : (colors.length === 0 || anyColor(colors)) && tags.every((group) => group.some(lineHas));
      return (
        together &&
        onAnnotation
          .filter(isExcluded)
          .flat()
          .every((condition) => (condition.key === "color" ? !anyColor([condition]) : !lineHas(condition)))
      );
    },
    unit: () => true,
  };
}

export function isUnknown(
  facts: ConditionFacts,
  { key, value }: OracleCondition,
  rowCount: number,
): boolean {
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
    case "author":
      return (
        rowCount === 0 &&
        ![...facts.papers].some(
          ([itemID, paper]) =>
            !facts.trashed.has(itemID) && paperHolds({ key, value, excluded: false }, paper),
        )
      );
    default:
      return false;
  }
}
