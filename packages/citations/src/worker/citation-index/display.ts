import { regex } from "@zotlit/config/regex";
export const MARKDOWN_ESCAPE_OR_REFERENCE = regex(
  "\\\\([!-/:-@\\[-`{-~])|&(?:#(?:[0-9]{1,7}|x[0-9a-f]{1,6})|[a-z0-9]{1,31});",
  "gi",
);
// In a citation, Obsidian draws markup in a URL, and `_` in a word, where Pandoc reads text.
export const MARKUP = /[*_~=]/g;
export function normalize(text: string) {
  return text
    .replaceAll(/\s/g, "")
    .replaceAll(/[“”]/g, '"')
    .replaceAll(/[‘’]/g, "'")
    .replaceAll("–", "--")
    .replaceAll("—", "---")
    .replaceAll("…", "...");
}
