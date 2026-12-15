import { regex } from "@zotlit/config/regex";
import { searchFold } from "@zotlit/shared/search-fold";

import type { QueryDataset } from "./dataset.ts";

export const SHORT_FORMS = ["hasTag", "hasColor"] as const;
export type ShortForm = (typeof SHORT_FORMS)[number];

export const isShortForm = (name: string): name is ShortForm =>
  (SHORT_FORMS as readonly string[]).includes(name);

export type LongForms = {
  readonly [Name in ShortForm]: (values: readonly string[]) => string;
};

const quote = (text: string): string => JSON.stringify(text);

export const anyOf = (tests: readonly string[]): string =>
  tests.length === 1 ? tests[0]! : `(${tests.join(" || ")})`;

export type FieldPrefix =
  | ""
  | "item."
  | "attachment."
  | "value."
  | "value.attachment."
  | "match.";

export const tagTest = (at: FieldPrefix, names: readonly string[]): string =>
  names.length === 1
    ? `${at}tags.contains(${quote(names[0]!)})`
    : `${at}tags.containsAny(${names.map(quote).join(", ")})`;

const HEX = regex("^#?(?<hex>[0-9a-f]{6})$", "u");

export const hexOf = (color: string): string | null => {
  const hex = HEX.exec(searchFold(color))?.groups.hex;
  return hex === undefined ? null : `#${hex}`;
};

export const colorTest = (at: FieldPrefix, colors: readonly string[]): string =>
  anyOf(
    colors.map((color) => {
      const hex = hexOf(color);
      return hex === null
        ? `${at}colorName == ${quote(searchFold(color))}`
        : `${at}color == ${quote(hex)}`;
    }),
  );

const onAnnotations = (test: string) =>
  `annotations.filter(${test}).length > 0`;

export const LONG_FORMS: { readonly [Id in QueryDataset["id"]]: LongForms } = {
  items: {
    hasTag: (names) =>
      anyOf([
        tagTest("", names),
        `attachments.filter(${tagTest("value.", names)}).length > 0`,
        onAnnotations(tagTest("value.", names)),
      ]),
    hasColor: (colors) => onAnnotations(colorTest("value.", colors)),
  },
  attachments: {
    hasTag: (names) =>
      anyOf([
        tagTest("", names),
        tagTest("item.", names),
        onAnnotations(tagTest("value.", names)),
      ]),
    hasColor: (colors) => onAnnotations(colorTest("value.", colors)),
  },
  annotations: {
    hasTag: (names) =>
      anyOf([
        tagTest("", names),
        tagTest("attachment.", names),
        tagTest("item.", names),
      ]),
    hasColor: (colors) => colorTest("", colors),
  },
};
