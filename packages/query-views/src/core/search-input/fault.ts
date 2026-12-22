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

/** What the line of a fault says. */
export type FaultLine =
  | { readonly _tag: "NoWord" }
  | { readonly _tag: "OnlyExcluded" }
  | { readonly _tag: "ExcludedNeedsWord" }
  | { readonly _tag: "BadYear"; readonly value: string }
  | {
      readonly _tag: "Form";
      readonly form: UnsupportedSearchForm;
      readonly part: string;
    }
  | {
      readonly _tag: "KeyBeforeEach";
      readonly part: string;
      readonly form: string;
    };

export function faultLine({ text, problem }: SearchFault): FaultLine {
  switch (problem.problem) {
    case "no-word":
      if (!problem.excluded) return { _tag: "NoWord" };
      return {
        _tag: problem.conditions ? "ExcludedNeedsWord" : "OnlyExcluded",
      };
    case "year":
      return { _tag: "BadYear", value: problem.value };
    case "form": {
      const { kind, from, to } = problem.part;
      const part = text.slice(from, to);
      const written =
        kind === "word-or-condition" ? keyBeforeEach(part) : undefined;
      return written === undefined
        ? { _tag: "Form", form: kind, part }
        : { _tag: "KeyBeforeEach", part, form: written };
    }
  }
}

export function faultText(line: FaultLine): string {
  switch (line._tag) {
    case "NoWord":
      return m.search_input_no_word();
    case "OnlyExcluded":
      return m.search_input_only_excluded();
    case "ExcludedNeedsWord":
      return m.search_input_excluded_needs_word();
    case "BadYear":
      return m.search_input_bad_year({ value: line.value });
    case "Form":
      return FORM_TEXT[line.form]({ part: line.part });
    case "KeyBeforeEach":
      return m.search_input_form_key_before_each({
        part: line.part,
        form: line.form,
      });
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
