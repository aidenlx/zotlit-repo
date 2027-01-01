// The citation key follows jgm/pandoc `src/Text/Pandoc/Parsing/Citations.hs` (Pandoc 3.10.1).
// Original implementation © 2006-2024 John MacFarlane, GPL-2.0-or-later. See NOTICE.

import { regex } from "@zotlit/config/regex";

import { assertCitationItems } from "./citation-items.ts";

const SIMPLE_KEY_SOURCE =
  "[\\p{L}\\p{N}_*](?:[\\p{L}\\p{N}_]|[:.#$%&+?<>~/-](?=[\\p{L}\\p{N}_])|[:/](?=/))*";

const FIRST_KEY = regex(`^@(?:(${SIMPLE_KEY_SOURCE})|\\{([^{}\\s]+)[}])`, "u");
export function firstCitationKey(text: string) {
  const match = FIRST_KEY.exec(text);
  return match
    ? { start: 0, end: match[0].length, citationKey: match[1] ?? match[2]! }
    : null;
}

const WHOLE_SIMPLE_KEY =
  /^[\p{L}\p{N}_*](?:[\p{L}\p{N}_]|[:.#$%&+?<>~/-](?=[\p{L}\p{N}_])|[:/](?=\/))*$/u;

export type PandocCitationMode =
  | "normal"
  | "author-in-text"
  | "suppress-author";

export type PandocCitationForm = "normal" | "prefer-author-in-text";

export interface PandocTextSpan {
  readonly start: number;
  readonly end: number;
}

export interface PandocLocator {
  readonly label: string;
  readonly value: string;
}

export interface PandocCitationItem {
  readonly citationKey: string | null;
  readonly prefix: string | null;
  readonly suffix: string | null;
  readonly locator: PandocLocator | null;
  readonly suppressAuthor: boolean;
}

export interface ScannedPandocCitationItem extends PandocTextSpan {
  readonly citationKey: string;
  readonly mode: PandocCitationMode;
  readonly suppressAuthor: boolean;
  readonly prefix: string | null;
  readonly suffix: string | null;
  readonly locator: PandocLocator | null;
}

export interface ScannedPandocCitation extends PandocTextSpan {
  readonly mode: PandocCitationMode;
  readonly items: readonly ScannedPandocCitationItem[];
}

export type PandocCitationErrorCode =
  | "invalid-input"
  | "unrepresentable-value"
  | "unsafe-affix"
  | "unsafe-locator"
  | "formatter-invariant";

export type PandocCitationProperty =
  | "items"
  | "form"
  | "citationKey"
  | "prefix"
  | "suffix"
  | "locator"
  | "locator.label"
  | "locator.value";

export class PandocCitationError extends Error {
  readonly code: PandocCitationErrorCode;
  readonly itemIndex: number | null;
  readonly property: PandocCitationProperty;

  constructor(
    code: PandocCitationErrorCode,
    message: string,
    {
      itemIndex = null,
      property,
      cause,
    }: {
      itemIndex?: number | null;
      property: PandocCitationProperty;
      cause?: unknown;
    },
  ) {
    super(message, { cause });
    this.name = "PandocCitationError";
    this.code = code;
    this.itemIndex = itemIndex;
    this.property = property;
  }
}

export function formatPandocCitation(
  items: readonly PandocCitationItem[],
  form: PandocCitationForm = "normal",
): string {
  assertFormatInput(items, form);
  const keyed = items.flatMap((item, itemIndex) =>
    item.citationKey === null ? [] : [{ item, itemIndex }],
  );
  if (keyed.length === 0) return "";
  for (const { item, itemIndex } of keyed) {
    assertSafeItemProperties(item, itemIndex);
  }
  return formatKeyedCitation(keyed, form);
}

export function writtenCitation(
  items: readonly PandocCitationItem[],
  form: PandocCitationForm,
) {
  const source = formatPandocCitation(items, form);
  const author = source.startsWith("@");
  let offset = 0;
  const written = items.flatMap((item, i): ScannedPandocCitationItem[] => {
    if (item.citationKey === null) return [];
    const token = encodeKey(item.citationKey, i);
    const at = source.indexOf(token, offset);
    offset = at + token.length;
    return [
      {
        ...item,
        citationKey: item.citationKey,
        start: at - Number(item.suppressAuthor),
        end: offset,
        mode: item.suppressAuthor
          ? "suppress-author"
          : author && at === 0
            ? "author-in-text"
            : "normal",
      },
    ];
  });
  const parsed: ScannedPandocCitation = {
    start: 0,
    end: source.length,
    items: written,
    mode: author ? "author-in-text" : "normal",
  };
  return { source, parsed };
}

function formatKeyedCitation(
  keyed: readonly { item: PandocCitationItem; itemIndex: number }[],
  form: PandocCitationForm,
): string {
  const first = keyed[0]!;
  const authorInText =
    form === "prefer-author-in-text" &&
    first.item.prefix === null &&
    !first.item.suppressAuthor;
  const source = authorInText
    ? formatAuthorInText(first, keyed.slice(1))
    : `[${keyed
        .map(({ item, itemIndex }) => formatNormalItem(item, itemIndex))
        .join("; ")}]`;
  return source;
}

function assertFormatInput(
  items: readonly PandocCitationItem[],
  form: PandocCitationForm,
): void {
  if (form !== "normal" && form !== "prefer-author-in-text") {
    throw invalidInput(`Unknown Pandoc Citation form: ${String(form)}`, "form");
  }
  assertCitationItems(items, (message, itemIndex) =>
    invalidInput(message, "items", itemIndex),
  );
}

function invalidInput(
  message: string,
  property: "items" | "form",
  itemIndex: number | null = null,
): PandocCitationError {
  return new PandocCitationError("invalid-input", message, {
    itemIndex,
    property,
  });
}

function assertSafeItemProperties(
  item: PandocCitationItem,
  itemIndex: number,
): void {
  if (item.prefix !== null && !isSafeAffix(item.prefix, "prefix")) {
    throw unsafeAffix("prefix", itemIndex);
  }
  if (item.suffix !== null && !isSafeAffix(item.suffix, "suffix")) {
    throw unsafeAffix("suffix", itemIndex);
  }
  if (item.locator === null) return;
  const { label, value } = item.locator;
  if (label === "" || /\s/u.test(label)) {
    throw unsafeLocator("locator.label", itemIndex);
  }
  if (value === "" || /[\r\n]/u.test(value)) {
    throw unsafeLocator("locator.value", itemIndex);
  }
  if (/[{};[\]@]/u.test(label)) throw unsafeLocator("locator.label", itemIndex);
  if (/[{};[\]@]/u.test(value)) throw unsafeLocator("locator.value", itemIndex);
}

function isSafeAffix(value: string, property: "prefix" | "suffix") {
  if (/[\r\n;@]/u.test(value)) return false;
  if (property === "prefix" && /[\p{L}\p{N}.]$/u.test(value)) return false;
  let depth = 0;
  for (const ch of value) {
    if (ch === "[") depth++;
    if (ch === "]" && --depth < 0) return false;
  }
  return depth === 0;
}

function unsafeAffix(
  property: "prefix" | "suffix",
  itemIndex: number,
): PandocCitationError {
  return new PandocCitationError(
    "unsafe-affix",
    `Citation Item ${itemIndex + 1} has a ${property} that changes Citation structure`,
    { itemIndex, property },
  );
}

function unsafeLocator(
  property: "locator.label" | "locator.value",
  itemIndex: number,
): PandocCitationError {
  return new PandocCitationError(
    "unsafe-locator",
    `Citation Item ${itemIndex + 1} has a ${property} Pandoc cannot preserve`,
    { itemIndex, property },
  );
}

function formatAuthorInText(
  first: { item: PandocCitationItem; itemIndex: number },
  later: readonly { item: PandocCitationItem; itemIndex: number }[],
): string {
  const key = encodeKey(first.item.citationKey!, first.itemIndex);
  const firstTrailing = `${locatorSource(first.item, "")}${
    first.item.suffix ?? ""
  }`;
  const laterItems = later.map(({ item, itemIndex }) =>
    formatNormalItem(item, itemIndex),
  );
  const trailing = [firstTrailing, ...laterItems]
    .filter((part) => part !== "")
    .join("; ");
  return trailing === "" ? key : `${key} [${trailing}]`;
}

function formatNormalItem(item: PandocCitationItem, itemIndex: number): string {
  return `${item.prefix ?? ""}${item.suppressAuthor ? "-" : ""}${encodeKey(
    item.citationKey!,
    itemIndex,
  )}${locatorSource(item, ", ")}${item.suffix ?? ""}`;
}

function encodeKey(citationKey: string, itemIndex: number): string {
  if (citationKey === "" || /\s/u.test(citationKey)) {
    throw unrepresentableKey(citationKey, itemIndex);
  }
  if (WHOLE_SIMPLE_KEY.test(citationKey)) return `@${citationKey}`;
  if (!hasBalancedBraces(citationKey)) {
    throw unrepresentableKey(citationKey, itemIndex);
  }
  return `@{${citationKey}}`;
}

function unrepresentableKey(
  citationKey: string,
  itemIndex: number,
): PandocCitationError {
  return new PandocCitationError(
    "unrepresentable-value",
    `Citation Item ${itemIndex + 1} has a citation key Pandoc cannot represent: ${JSON.stringify(citationKey)}`,
    { itemIndex, property: "citationKey" },
  );
}

function hasBalancedBraces(value: string): boolean {
  let depth = 0;
  for (const char of value) {
    if (char === "{") depth += 1;
    if (char === "}" && (depth -= 1) < 0) return false;
  }
  return depth === 0;
}

function isBarePage(value: string, suffix: string | null): boolean {
  const firstWord = suffix?.match(/[^\s,;]\S*/u)?.[0] ?? "";
  return (
    !/\d/u.test(firstWord) &&
    value
      .split(/,? /u)
      .every((word) => /^[a-zA-Z0-9–-]+$/u.test(word) && /\d/u.test(word))
  );
}

export const LOCATOR_LABEL_SHORT = {
  book: "bk.",
  chapter: "chap.",
  column: "col.",
  figure: "fig.",
  folio: "fol.",
  issue: "no.",
  line: "l.",
  note: "n.",
  opus: "op.",
  page: "p.",
  paragraph: "para.",
  part: "pt.",
  section: "sec.",
  "sub-verbo": "s.v.",
  verse: "v.",
  volume: "vol.",
} as const;

const locatorKinds = new Map<string, string>(
  Object.entries(LOCATOR_LABEL_SHORT).map(([kind, short]) => [short, kind]),
);

function locatorSource(
  { locator, suffix }: PandocCitationItem,
  prefix: string,
): string {
  if (locator === null) return "";
  const { label, value } = locator;
  if (label === "p." && isBarePage(value, suffix)) return prefix + value;
  const kind = locatorKinds.get(label);
  const term = kind && kind !== "page" ? `[${label}]{zotlit=${kind}}` : label;
  return `${prefix}{${term} ${value}}`;
}
