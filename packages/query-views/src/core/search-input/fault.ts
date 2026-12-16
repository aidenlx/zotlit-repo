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
