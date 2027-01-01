import type { ZoteroUserIdentity } from "#queries/account.ts";
import type { Creator, Item } from "#queries/items.ts";

import { regex } from "@zotlit/config/regex";
import type { EdtfDate } from "@zotlit/zotero-compat";
import { parseCitationDate, parseExtraDate } from "@zotlit/zotero-compat";
import { FIELD_ALIASES } from "@zotlit/zotero-types";
import {
  CREATOR_TYPE_TO_CSL_NAME,
  CSL_DATE_FIELD_MAP,
  CSL_TEXT_FIELD_CANDIDATES,
  ITEM_TYPE_TO_CSL_TYPE,
} from "@zotlit/zotero-types/csl";
import { isMultipartDate } from "@zotlit/zotero-types/date";

import type { CslPersonName } from "./zt-csl-name.ts";
import { parseNameParticles } from "./zt-csl-name.ts";
import type { ItemDate } from "./zt-date.ts";
import { parseItemDate, parseOriginalDate } from "./zt-date.ts";
import { extraToCsl } from "./zt-extra-to-csl.ts";
import { itemUri } from "./zt-uri.ts";

export type CslName = CslPersonName | { literal: string };

type CslDateParts = [number] | [number, number] | [number, number, number];

export type CslDate =
  | {
      "date-parts": [CslDateParts] | [CslDateParts, CslDateParts];
      circa?: true;
      season?: string;
    }
  | { literal: string };

export interface CslItemData {
  id: string;
  type: string;
  [variable: string]: unknown;
}

const EVENT_PLACE_ITEM_TYPES: ReadonlySet<string> = new Set([
  "audioRecording",
  "presentation",
  "videoRecording",
]);

const FIRST_ISBN_RE = /^(?:97[89]-?)?(?:\d-?){9}[\dx](?!-)\b/i;

export function itemToCsl(
  item: Item,
  user: Pick<ZoteroUserIdentity, "userID" | "localUserKey">,
): CslItemData {
  const { itemType } = item.fields;
  const fields = itemFieldValues(item);
  const text = textVariables(fields, itemType);
  const dates = dateVariables(fields);
  if (text.note) text.note = applyExtraDates(text.note, dates);
  return {
    id: itemUri(item.key, item.groupID, user) ?? item.indexedKey,
    type: cslItemType(itemType),
    ...text,
    ...nameVariables(item),
    ...dates,
  };
}

function cslItemType(itemType: string): string {
  const cslType = ITEM_TYPE_TO_CSL_TYPE[itemType];
  if (!cslType) throw new Error(`Unexpected Zotero Item type "${itemType}"`);
  return cslType;
}

function itemFieldValues(item: Item): ReadonlyMap<string, string> {
  const fields = new Map<string, string>();
  const put = (name: string, value: string | null | undefined): void => {
    if (typeof value === "string" && value !== "" && !fields.has(name))
      fields.set(name, value);
  };
  for (const [name, value] of Object.entries(item.fields)) {
    if (name === "itemType" || typeof value !== "string") continue;
    put(name, value);
    const baseField = FIELD_ALIASES[name];
    if (baseField) put(baseField, value);
  }
  for (const [name, value] of item.customFields) put(name, value);
  return fields;
}

function textVariables(
  fields: ReadonlyMap<string, string>,
  itemType: string,
): Record<string, string> {
  const isEventPlaceType = EVENT_PLACE_ITEM_TYPES.has(itemType);
  const variables: Record<string, string> = {};
  for (const [variable, defaultCandidates] of Object.entries(
    CSL_TEXT_FIELD_CANDIDATES,
  )) {
    if (variable === "shortTitle") continue;
    if (isEventPlaceType && variable === "publisher-place") continue;
    const candidates =
      isEventPlaceType && variable === "event-place"
        ? ["place"]
        : defaultCandidates;
    for (const field of candidates) {
      const value = fields.get(field);
      if (value === undefined) continue;
      const cslValue = field === "ISBN" ? firstIsbn(value) : value;
      variables[variable] = stripEnclosingQuotes(
        field === "extra" ? extraToCsl(cslValue) : cslValue,
      );
      break;
    }
  }
  return variables;
}

function firstIsbn(value: string): string {
  return FIRST_ISBN_RE.exec(value)?.[0] ?? value;
}

function stripEnclosingQuotes(value: string): string {
  return value.startsWith('"') && value.indexOf('"', 1) === value.length - 1
    ? value.slice(1, -1)
    : value;
}

function nameVariables(item: Item): Record<string, CslName[]> {
  const variables: Record<string, CslName[]> = {};
  for (const creator of item.creators) {
    const variable =
      CREATOR_TYPE_TO_CSL_NAME[creator.creatorType] ??
      (creator.creatorType === item.primaryCreatorType ? "author" : null);
    const name = variable ? toCslName(creator) : null;
    if (!variable || !name) continue;
    (variables[variable] ??= []).push(name);
  }
  return variables;
}

function toCslName(creator: Creator): CslName | null {
  const { firstName, lastName, fieldMode } = creator;
  if (fieldMode === 1 && lastName && !firstName) return { literal: lastName };
  if (lastName || firstName) {
    const name: CslPersonName = {
      family: lastName ?? "",
      given: firstName ?? "",
    };
    if (name.family && name.given) parseNameParticles(name);
    return name;
  }
  return null;
}

function dateVariables(
  fields: ReadonlyMap<string, string>,
): Record<string, CslDate> {
  const variables: Record<string, CslDate> = {};
  for (const [variable, field] of Object.entries(CSL_DATE_FIELD_MAP)) {
    const raw = fields.get(field);
    if (!raw) continue;
    const date = toCslDate(raw, field);
    if (date) variables[variable] = date;
  }
  return variables;
}

const EXTRA_DATE_VARIABLES = new Set([
  "issued",
  "event-date",
  "original-date",
  "publication-date",
  "available-date",
  "submitted",
]);
const EXTRA_FIELD_RE = regex("^([-_a-z]+|[A-Z]+):([^}]+)$");

function applyExtraDates(note: string, dates: Record<string, CslDate>): string {
  const lines = note.split("\n");
  for (const [index, line] of lines.entries()) {
    if (!line.trim()) continue;
    const match = EXTRA_FIELD_RE.exec(line);
    if (!match) {
      if (index === 0) continue;
      break;
    }
    const [, variable, value] = match;
    if (!EXTRA_DATE_VARIABLES.has(variable)) continue;
    const parsed = parseExtraDate(value);
    if (parsed === false) continue;
    dates[variable] = parsedCslDate(parsed);
    lines[index] = "";
  }
  return lines.join("\n");
}

const SQL_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function parseDateField(raw: string | undefined): ItemDate | null {
  return parseItemDate(raw && SQL_DATE_RE.test(raw) ? `${raw} ` : raw);
}

function localAccessDate(raw: string | undefined): string | undefined {
  if (!raw || SQL_DATE_RE.test(raw)) return raw;
  const instant = accessDateInstant(raw);
  return instant
    ?.toZonedDateTimeISO(Temporal.Now.timeZoneId())
    .toPlainDate()
    .toString();
}

function accessDateInstant(raw: string): Temporal.Instant | null {
  try {
    return Temporal.Instant.from(
      raw.includes("T") ? raw : `${raw.replace(" ", "T")}Z`,
    );
  } catch {
    return null;
  }
}

function cslDateParts({ year, month, day }: EdtfDate): CslDateParts {
  if (month === undefined) return [year];
  return day === undefined ? [year, month + 1] : [year, month + 1, day];
}

function parsedCslDate(
  parsed: Exclude<ReturnType<typeof parseCitationDate>, false>,
): CslDate {
  if ("literal" in parsed) return parsed;
  const begin = cslDateParts(parsed.begin);
  return {
    "date-parts": parsed.end ? [begin, cslDateParts(parsed.end)] : [begin],
    ...(parsed.circa && { circa: true }),
    ...(parsed.season && { season: parsed.season }),
  };
}

function toCslDate(raw: string, field: string): CslDate | null {
  const prefix = isMultipartDate(raw) ? raw.slice(0, 10) : undefined;
  const text = prefix ? raw.slice(11) : raw;
  const parsed = field !== "accessDate" && parseCitationDate(text, prefix);
  if (parsed !== false) return parsedCslDate(parsed);

  const date =
    field === "originalDate"
      ? parseOriginalDate(raw)
      : parseDateField(field === "accessDate" ? localAccessDate(raw) : raw);
  if (!date) return null;
  if (date.year === null) return { literal: text };
  if (date.day !== null)
    return { "date-parts": [[date.year, date.month, date.day]] };
  if (date.month !== null) return { "date-parts": [[date.year, date.month]] };

  const season = text
    .split(" ")
    .filter((part) => part !== "" && Number.isNaN(Number(part)))
    .join(" ")
    .trim();
  return season
    ? { "date-parts": [[date.year]], season }
    : { "date-parts": [[date.year]] };
}
