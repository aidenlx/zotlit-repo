import type { ReaderHost } from "#/core/host.ts";

import { regex } from "@zotlit/config/regex";

import { englishStrings } from "#/generated/strings.ts";

const PLACEHOLDER = regex("\\{(?<name>\\w+)}", "g");

/** The English text of a reader message, for a host with no language packs. */
export const englishT: ReaderHost["t"] = (key, vars = {}) => {
  const text = englishStrings[key];
  const form =
    typeof text === "string"
      ? text
      : Number(vars[text.count]) === 1
        ? text.one
        : text.other;
  return form.replaceAll(PLACEHOLDER, (whole, name: string) =>
    name in vars ? String(vars[name]) : whole,
  );
};
