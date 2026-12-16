import { keyBeforeEach, readSearch } from "@zotlit/item-query";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { UnsupportedSearchForm } from "@zotlit/shared/search-string";

export interface SearchFault {
  readonly text: string;
  readonly message: string;
  readonly hint: string;
  readonly form?: UnsupportedSearchForm;
  readonly span?: { readonly from: number; readonly to: number };
}

export type Keys =
  | { readonly _tag: "Typed"; readonly msSinceKey: number }
  | { readonly _tag: "Idle" };

export interface Typing {
  readonly focused: boolean;
  readonly keys: Keys;
}

export type FaultView =
  | { readonly _tag: "None" }
  | { readonly _tag: "Waiting"; readonly showsIn: number }
  | { readonly _tag: "Shown"; readonly fault: SearchFault };

export const FAULT_PAUSE_MS = 800;

const NONE: FaultView = { _tag: "None" };
const OPEN_QUOTE = /^["“”＂]$/u;

const mayStillBeTyped = ({ text, span }: SearchFault) => {
  const after = text.slice(span?.to ?? text.trimEnd().length);
  return after === "" || OPEN_QUOTE.test(after);
};

const FORM_TEXT: {
  readonly [Form in UnsupportedSearchForm]: (input: { part: string }) => string;
} = {
  "word-or-condition": m.search_input_form_word_or_condition,
  "two-keys": m.search_input_form_two_keys,
  "excluded-in-or": m.search_input_form_excluded_in_or,
  "more-in-parentheses": m.search_input_form_more_in_parentheses,
  "nested-parentheses": m.search_input_form_nested_parentheses,
  "excluded-parentheses": m.search_input_form_excluded_parentheses,
};

function problemText(text: string): string | undefined {
  const read = readSearch(text);
  if (!("problem" in read)) return undefined;
  switch (read.problem) {
    case "year":
      return m.search_input_bad_year({ value: read.value });
    case "no-word":
      if (!read.excluded) return undefined;
      return read.conditions
        ? m.search_input_excluded_needs_word()
        : m.search_input_only_excluded();
    case "form":
      return undefined;
  }
}

export function faultText({ text, message, hint, form, span }: SearchFault) {
  if (form === undefined || span === undefined)
    return problemText(text) ?? `${message} ${hint}`;
  const part = text.slice(span.from, span.to);
  const written =
    form === "word-or-condition" ? keyBeforeEach(part) : undefined;
  return written === undefined
    ? FORM_TEXT[form]({ part })
    : m.search_input_form_key_before_each({ part, form: written });
}

export function faultView(
  fault: SearchFault | null,
  text: string,
  { focused, keys }: Typing,
): FaultView {
  if (fault === null || fault.text !== text) return NONE;
  return focused &&
    keys._tag === "Typed" &&
    keys.msSinceKey < FAULT_PAUSE_MS &&
    mayStillBeTyped(fault)
    ? { _tag: "Waiting", showsIn: FAULT_PAUSE_MS - keys.msSinceKey }
    : { _tag: "Shown", fault };
}
