import { regex } from "@zotlit/config/regex";
import { searchFold } from "@zotlit/shared/search-fold";

import type { QueryDataset } from "./dataset.ts";

export const SHORT_FORMS = ["hasTag", "hasColor"] as const;
export type ShortForm = (typeof SHORT_FORMS)[number];

export const isShortForm = (name: string): name is ShortForm =>
  (SHORT_FORMS as readonly string[]).includes(name);

/** The Filter Expression that a short form stands for on one dataset, from the values of its call. */
export type LongForms = {
  readonly [Name in ShortForm]: (values: readonly string[]) => string;
};

const quote = (text: string): string => JSON.stringify(text);

export const anyOf = (tests: readonly string[]): string =>
  tests.length === 1 ? tests[0]! : `(${tests.join(" || ")})`;

/** The fields of the record start with `at`: "", "item.", "value." or "value.attachment.". */
export const tagTest = (at: string, names: readonly string[]): string =>
  names.length === 1
    ? `${at}tags.contains(${quote(names[0]!)})`
    : `${at}tags.containsAny(${names.map(quote).join(", ")})`;

const HEX = regex("^#?(?<hex>[0-9a-f]{6})$", "u");

/** The hex value of a color in lower case with its #, or null for a name. */
export const hexOf = (color: string): string | null => {
  const hex = HEX.exec(searchFold(color))?.groups.hex;
  return hex === undefined ? null : `#${hex}`;
};

export const colorTest = (at: string, colors: readonly string[]): string =>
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

/** The tag family: the row or a record in its line has one of the tags. */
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
