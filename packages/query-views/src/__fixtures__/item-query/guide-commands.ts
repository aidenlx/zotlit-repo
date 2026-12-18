import type { WordSearch } from "#worker/item-query/search-help.ts";

import { regex } from "@zotlit/config/regex";

import { SEARCH_HELP } from "#worker/item-query/search-help.ts";

export function unsupportedFeature(mode: WordSearch, text: string) {
  const normalized = text.replaceAll(/\s+/gu, " ");
  for (const [required, help] of Object.entries(SEARCH_HELP)) {
    if (required === mode) continue;
    for (const pattern of help.features) {
      const match = pattern.exec(normalized);
      if (match) return match[0];
    }
  }
  return undefined;
}

export function* guideCommands(guide: string) {
  for (const line of guide.split("\n")) {
    const match = regex(
      "^obsidian +(?:vault=(?:'[^']*'|\"[^\"]*\"|\\S+) +)?(zotlit:query[\\w-]*)(.*)$",
      "u",
    ).exec(line.trim());
    if (!match) continue;
    const [, command, rest] = match;
    if (
      rest.startsWith(" [") ||
      rest.startsWith(" kind=<") ||
      rest.startsWith(" id=<")
    )
      continue;
    const args: Record<string, string> = {};
    let text = rest.replace(/ > [\w.-]+$/u, "");
    while (text) {
      const part = regex(
        "^ +([\\w-]+)=('(?:[^']|'\"'\"')*'|\"[^\"]*\"|\\S+)",
        "u",
      ).exec(text);
      if (!part) throw new Error(`Cannot read guide example: ${line}`);
      const [token, key, value] = part;
      args[key] =
        value.startsWith("'") || value.startsWith('"')
          ? value.slice(1, -1).replaceAll(`'"'"'`, "'")
          : value;
      text = text.slice(token.length);
    }
    yield { line: line.trim(), command, args };
  }
}
