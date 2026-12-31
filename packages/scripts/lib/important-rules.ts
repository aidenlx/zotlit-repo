import { regex } from "@zotlit/config/regex";

const applied = regex("@apply\\s+([^;{}]+)", "g");

export function importantRules(
  file: string,
  css: string,
  { insteadOfImportant }: { readonly insteadOfImportant: string },
): string[] {
  const at = (index: number) =>
    `${file}:${css.slice(0, index).split("\n").length}`;
  const errors: string[] = [];
  for (const { index } of css.matchAll(/!\s*important/gi)) {
    const start =
      Math.max(
        css.lastIndexOf(";", index),
        css.lastIndexOf("{", index),
        css.lastIndexOf("}", index),
      ) + 1;
    const declaration = css.slice(start, index).trim();
    // A cursor that must hold over every element while a drag runs is the one use of !important.
    if (/^cursor\s*:/i.test(declaration)) continue;
    errors.push(
      `${at(index)} declares "${declaration}" with !important, which a user snippet cannot override: ${insteadOfImportant}`,
    );
  }
  for (const { index, 1: list = "" } of css.matchAll(applied))
    for (const utility of list.trim().split(/\s+/))
      if (utility.endsWith("!") || /(?:^|:)!/.test(utility))
        errors.push(
          `${at(index)} applies "${utility}" with the important modifier, which a user snippet cannot override: ${insteadOfImportant}`,
        );
  return errors;
}
