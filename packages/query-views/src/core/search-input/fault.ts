import type { SearchProblem } from "@zotlit/item-query";
import { keyBeforeEach, readSearch } from "@zotlit/item-query";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { UnsupportedSearchForm } from "@zotlit/shared/search-string";

/** A search text that the reader of the engine refuses, and its problem. It holds no sentence of the engine, so each fault shows in the language of the UI. */
export interface SearchFault {
  readonly text: string;
  readonly problem: SearchProblem;
}

export function searchFault(text: string): SearchFault | null {
  const read = readSearch(text);
  return "problem" in read ? { text, problem: read } : null;
}

/** The part of the text that a form error names; the other problems name no part. */
export const faultSpan = ({
  problem,
}: SearchFault): { readonly from: number; readonly to: number } | null =>
  problem.problem === "form"
    ? { from: problem.part.from, to: problem.part.to }
    : null;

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

const mayStillBeTyped = (fault: SearchFault) => {
  const after = fault.text.slice(
    faultSpan(fault)?.to ?? fault.text.trimEnd().length,
  );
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

export function faultText({ text, problem }: SearchFault): string {
  switch (problem.problem) {
    case "no-word":
      if (!problem.excluded) return m.search_input_no_word();
      return problem.conditions
        ? m.search_input_excluded_needs_word()
        : m.search_input_only_excluded();
    case "year":
      return m.search_input_bad_year({ value: problem.value });
    case "form": {
      const { kind, from, to } = problem.part;
      const part = text.slice(from, to);
      const written =
        kind === "word-or-condition" ? keyBeforeEach(part) : undefined;
      return written === undefined
        ? FORM_TEXT[kind]({ part })
        : m.search_input_form_key_before_each({ part, form: written });
    }
  }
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
