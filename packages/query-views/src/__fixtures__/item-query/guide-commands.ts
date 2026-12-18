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

export function* cloudExamples(guide: string) {
  let section = "";
  let fenced = false;
  for (const raw of guide.split("\n")) {
    if (/^\s*```/u.test(raw)) {
      fenced = !fenced;
      continue;
    }
    const line = raw.trim();
    if (!line) continue;
    if (["FILTER EXPRESSIONS", "ANNOTATION FILTERS", "SEARCH", "FIELDS AND PROJECTION PATHS", "GROUP RESULTS", "RESULTS AND DIAGNOSTICS"].includes(raw)) section = raw;
    const spans = [...line.matchAll(regex("`([^`]+)`","gu"))].map((match) => match[1]!);
    if (fenced || line.startsWith("obsidian "))
      spans.push(line);
    else if (/^    \S/u.test(raw) && spans.length === 0) {
      if (section === "SEARCH") spans.push(...line.split(/  +/u));
      else if ((section === "FILTER EXPRESSIONS" || section === "ANNOTATION FILTERS") && !/^(?:has |holds |repeats |names |compiles )/u.test(line))
        spans.push(line);
    }
    for(const code of spans) {
      if (/^(?:obsidian |zotlit:query)/u.test(code)) {
        if (code.includes("=<")) continue;
        const [command] = guideCommands(code.startsWith("obsidian ") ? code : `obsidian ${code}`);
        if (!command) throw new Error(code);
        yield command;
        continue;
      }
      if (/<[^>]+>/u.test(code)) continue;
      const args: Record<string,string> = {};
      if (/^[\w-]+=(?!=)/u.test(code)) {
        const [command] = guideCommands(`obsidian zotlit:query ${code}`);
        Object.assign(args,command!.args);
      } else if (/^-?\w+:/u.test(code)) args.search=code;
      else if (section === "GROUP RESULTS") args.group=code;
      else {
        args.filter=code;
        if(section==="FILTER EXPRESSIONS") args.from="items";
        if(section==="ANNOTATION FILTERS") args.from="annotations";
      }
      yield {command:"zotlit:query", line:code,args};
    }
  }
  if(fenced) throw new Error("Unclosed guide code block");
}
