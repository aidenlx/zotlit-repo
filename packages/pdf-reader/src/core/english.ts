import type { ReaderHost } from "#/core/host.ts";
import type { EnglishText } from "#/generated/strings.ts";

import { regex } from "@zotlit/config/regex";

import { englishStrings } from "#/generated/strings.ts";

const PLACEHOLDER = regex("\\{(?<name>\\w+)}", "g");

type Vars = Readonly<Record<string, string | number>>;

export function englishForm(text: EnglishText, vars: Vars): string {
  const form =
    typeof text === "string"
      ? text
      : Number(vars[text.count]) === 1
        ? text.one
        : text.other;
  return form.replaceAll(PLACEHOLDER, (whole, name: string) =>
    name in vars ? String(vars[name]) : whole,
  );
}

export const englishT: ReaderHost["t"] = (key, vars = {}) =>
  englishForm(englishStrings[key], vars);
