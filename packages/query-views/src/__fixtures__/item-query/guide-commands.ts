import type { WordSearch } from "#worker/item-query/search-help.ts";

import { regex } from "@zotlit/config/regex";

const FEATURES = {index:[
      /\b(?:vault|annotation-image|plugin log|library scope|this[.-](?:item|attachment)|on this device|on this machine|local Zotero)\b/iu,
      /\b(?:exports?(?!-unavailable:)|cancel\w*|output|csv|tsv|file receipts?)\b/iu,
      /\b(?:prefix[- ](?:search|match|quer|look)|(?:search|match|word) (?:by )?prefix|start of a longer word|full[- ]text|word search|search for a word|search units?|matched units?|search\.(?:terms|rest|indexes|found)|(?:paper|annotation|unit|word) index\b)/iu,
      /\b(?:matchCount|relevance(?!-without-search:)|snippets?|ranges|phrases?|words|searchKinds|longPhrase|droppedTerms|atLeast)\b/iu,
      /\b(?:a|one|second|another|extra|first|last|search|additional|more|new|single|next) word\b/iu,
      /\b(?:match\.(?:colorName|color|tags)|memory OR attention|search index|index of|windows? of (?:the newest )?matches)\b/iu,
      /\bmatches (?:cell|gives|holds|field|in fields)|(?:fields?[= ]|,|request |add |include |use |return )matches\b/iu,
    ],none:[]} satisfies Record<WordSearch,readonly RegExp[]>;

export function unsupportedFeature(mode: WordSearch, text: string) {
  const normalized = text.replaceAll(/\s+/gu, " ");
  for (const [required, patterns] of Object.entries(FEATURES)) {
    if (required === mode) continue;
    for (const pattern of patterns) {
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

const filterDatasets = new Map([
  ["FILTER EXPRESSIONS", "items"],
  ["ANNOTATION FILTERS", "annotations"],
]);

function* codeSpans(guide: string) {
  let section = "";
  let fenced = false;
  let heading = "";
  for (const raw of guide.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("```")) {
      fenced = !fenced;
      continue;
    }
    if (!line) continue;
    if (fenced || line.startsWith("obsidian ")) {
      if (
        !/^obsidian zotlit:query(?:-guide)? \[|^obsidian zotlit:query-values kind=</u.test(
          line,
        )
      )
        yield { section, code: line };
      continue;
    }
    if (
      filterDatasets.has(raw) ||
      [
        "SEARCH",
        "FIELDS AND PROJECTION PATHS",
        "GROUP RESULTS",
        "RESULTS AND DIAGNOSTICS",
      ].includes(raw)
    )
      section = raw;
    if (line.includes("`")) {
      const parts = line.split("`");
      if (parts.length % 2 === 0) throw new Error(line);
      for (let index = 1; index < parts.length; index += 2)
        yield { section, code: parts[index]! };
      continue;
    }
    if (raw === line) heading = line;
    if (heading === "TIME LIMIT" || !/^    \S/u.test(raw)) continue;
    if (section === "SEARCH") {
      for (const code of line.split(/  +/u))
        if (!code.includes("<")) yield { section, code };
    } else if (
      filterDatasets.has(section) &&
      !/^(?:has |holds |repeats |names |compiles )/u.test(line)
    )
      yield { section, code: line };
    else if (
      section === "GROUP RESULTS" ||
      /^(?:zotlit:query |[\w-]+=(?!=|<)|[!\w.]+\(|[\w.]+ (?:==|!=|>|<))/u.test(
        line,
      )
    )
      yield { section, code: line };
  }
  if (fenced) throw new Error("Unclosed guide code block");
}

export function* cloudExamples(guide: string) {
  for (const { section, code } of codeSpans(guide)) {
    if (/^(?:obsidian |zotlit:query|[\w-]+=(?!=))/u.test(code)) {
      const prefix = code.startsWith("obsidian ")
        ? ""
        : code.startsWith("zotlit:")
          ? "obsidian "
          : "obsidian zotlit:query ";
      const [command] = guideCommands(prefix + code);
      if (!command) throw new Error(code);
      yield command;
      continue;
    }
    const args: Record<string, string> = {};
    if (/^-?\w+:/u.test(code)) args.search = code;
    else if (section === "GROUP RESULTS") args.group = code;
    else {
      args.filter = code;
      const from = filterDatasets.get(section);
      if (from) args.from = from;
    }
    yield { command: "zotlit:query", line: code, args };
  }
}
