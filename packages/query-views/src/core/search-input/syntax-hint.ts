import { regex } from "@zotlit/config/regex";
import { isOneOfKey, nearMatches } from "@zotlit/item-query";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { SearchKey, SearchMark } from "@zotlit/shared/search-string";
import { SEARCH_KEYS, searchKeyName } from "@zotlit/shared/search-string";

import { writtenValue } from "./caret.ts";
import type { ValuePart } from "./field.ts";

/** A part of the text that the search does not read as the person can mean it. */
export type SyntaxHint =
  | { readonly form: "or-word"; readonly text: string }
  | {
      readonly form: "key";
      /** The key as typed, with its colon. */
      readonly key: string;
      readonly near: SearchKey | null;
    }
  | {
      readonly form: "list";
      readonly key: SearchKey;
      readonly excluded: boolean;
      readonly values: readonly string[];
    }
  | { readonly form: "open-group" };

const QUOTE = /["“”＂]/u;
const COMMA = /[,，]/u;
/** Latin letters of any width before a colon. A value after `//` is an address. */
const KEY = regex(
  "^[-－]?[(（]*(?<name>[A-Za-zＡ-Ｚａ-ｚ]{2,})(?<colon>[:：])(?!//)(?<value>.*)$",
  "u",
);

const isKey = (name: string): name is SearchKey =>
  (SEARCH_KEYS as readonly string[]).includes(name);

function keyHint(written: string, quotedNext: boolean): SyntaxHint[] {
  const { name, colon, value } = KEY.exec(written)?.groups ?? {};
  if (name === undefined || (value === "" && !quotedNext)) return [];
  const read = searchKeyName(name);
  if (isKey(read)) return [];
  const near = nearMatches(read, SEARCH_KEYS).find(isKey) ?? null;
  // A Chinese title has a full-width colon after a word such as AI.
  if (near === null && colon === "：") return [];
  return [{ form: "key", key: `${name}${colon}`, near }];
}

/** The hints of the words: an "or" that is no OR, and a key that the search does not have. */
export function wordHints(
  text: string,
  marks: readonly SearchMark[],
): SyntaxHint[] {
  const parts = marks.filter(({ kind }) => kind !== "parenthesis");
  const words = parts.flatMap(({ from, to, kind, openKey }, at) => {
    if (openKey || (kind !== "word" && kind !== "excluded")) return [];
    const written = text.slice(from, to);
    const between = at > 0 && at < parts.length - 1;
    if (kind === "word" && between && searchKeyName(written) === "or")
      return [{ form: "or-word" as const, text: written }];
    const next = parts[at + 1];
    return keyHint(written, next?.kind === "phrase" && next.from === to);
  });
  const said = words.map(syntaxHintText);
  return words.filter((_, at) => said.indexOf(said[at]!) === at);
}

/** The hints of the values that the library does not have and that hold a list, for the keys that take no list. */
export const listHints = (
  text: string,
  unknown: readonly ValuePart[],
): SyntaxHint[] =>
  unknown.flatMap(({ key, value, excluded, from }) => {
    if (isOneOfKey(key) || QUOTE.test(text.charAt(from - 1))) return [];
    const values = value.split(COMMA).filter((each) => each !== "");
    return values.length > 1
      ? [{ form: "list" as const, key, excluded, values }]
      : [];
  });

const withColon = (key: string) => `${key}:`;

export function syntaxHintText(hint: SyntaxHint): string {
  switch (hint.form) {
    case "or-word":
      return m.search_input_hint_or_word({ operator: hint.text });
    case "key":
      return hint.near === null
        ? m.search_input_hint_key({
            key: hint.key,
            keys: SEARCH_KEYS.map(withColon).join(" "),
          })
        : m.search_input_hint_key_near({
            key: hint.key,
            suggestion: withColon(hint.near),
          });
    case "list": {
      const { key, excluded, values } = hint;
      return m.search_input_hint_list({
        key: withColon(key),
        form: values
          .map(
            (value) =>
              `${excluded ? "-" : ""}${withColon(key)}${writtenValue(key, value)}`,
          )
          .join(excluded ? " " : " OR "),
      });
    }
    case "open-group":
      return m.search_input_hint_open_group();
  }
}
