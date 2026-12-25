import type { Creator, Item } from "@zotlit/db";
import { creatorTypePriority, parseItemDate } from "@zotlit/db/domain";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { runtime } from "@zotlit/plugin-messages/runtime.ts";
import { FIELD_ALIASES } from "@zotlit/zotero-types";

export type SummaryItem = Pick<Item, "key" | "creators" | "primaryCreatorType">;
export type SummaryItemFields = {
  readonly title?: string | null;
  readonly citationKey?: string | null;
  readonly date?: string | null;
};

export interface ItemSummary {
  title: string;
  subtitle: string;
  formatted: string;
}

/** The title of an Item, or the field that stands for it, such as the Case Name of a case. */
export function titleOf(fields: object): string | null {
  const title = Object.entries(fields).find(
    ([name, value]) => value && (FIELD_ALIASES[name] ?? name) === "title",
  );
  return title ? String(title[1]) : null;
}

export function itemSummary(
  item: SummaryItem,
  fields: SummaryItemFields,
): ItemSummary {
  const creators = creatorSummary(item);
  const date = fields.date ?? null;
  const year = parseItemDate(date)?.year ?? null;
  const title = titleOf(fields) ?? fields.citationKey ?? item.key;

  const subtitle = creators
    ? year === null
      ? creators
      : `${creators} (${year})`
    : year === null
      ? ""
      : `(${year})`;
  const formatted = subtitle ? `${subtitle}: ${title}` : title;
  return { title, subtitle, formatted };
}

export interface WorkLabel {
  byline: string;
  title: string;
}

export type WorkLabelFields = Pick<SummaryItemFields, "title" | "date"> & {
  readonly shortTitle?: string | null;
};

export function workLabel(
  item: Pick<SummaryItem, "creators" | "primaryCreatorType"> | null | undefined,
  fields: WorkLabelFields = {},
): WorkLabel | null {
  if (!item) return null;
  const creators = creatorSummary(item);
  const year = parseItemDate(fields.date ?? null)?.year ?? null;
  const title = fields.shortTitle?.trim() || titleOf(fields)?.trim() || "";
  if (!creators) {
    return title
      ? { byline: title, title: year === null ? "" : `${year}` }
      : null;
  }
  return {
    byline: year === null ? creators : `${creators} ${year}`,
    title,
  };
}

export function creatorSummary(
  item: Pick<SummaryItem, "creators" | "primaryCreatorType">,
): string {
  for (const creatorType of creatorTypePriority(item.primaryCreatorType)) {
    const creators = item.creators.filter((c) => c.creatorType === creatorType);
    if (creators.length === 0) continue;
    return summarizeCreators(creators);
  }
  return "";
}

function summarizeCreators(creators: readonly Creator[]): string {
  const first = creators[0]?.lastName ?? "";
  if (!first) return "";

  const second = creators[1]?.lastName ?? "";
  if (creators.length === 2 && second)
    return new Intl.ListFormat(runtime.getLocale()).format([first, second]);
  return m.creator_summary({ count: creators.length, first });
}
