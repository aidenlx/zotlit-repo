import type { UnsupportedSearchForm } from "@zotlit/shared/search-string";

/** The error of a failed answer, with the search text of its request. */
export interface SearchFault {
  readonly text: string;
  readonly message: string;
  readonly hint: string;
  readonly form?: UnsupportedSearchForm;
  readonly span?: { readonly from: number; readonly to: number };
}

export interface Typing {
  readonly focused: boolean;
  /** The time since the last key, or Infinity after Enter. */
  readonly quietFor: number;
}

export type FaultView =
  | { readonly _tag: "None" }
  | { readonly _tag: "Waiting"; readonly showsIn: number }
  | { readonly _tag: "Shown"; readonly fault: SearchFault };

export const FAULT_PAUSE_MS = 800;

const NONE: FaultView = { _tag: "None" };
const OPEN_QUOTE = /^["“”＂]$/u;

const reachesTheEnd = ({ text, span }: SearchFault) => {
  const after = text.slice(span?.to ?? text.trimEnd().length);
  return after === "" || OPEN_QUOTE.test(after);
};

/** A fault of the text shows, except while the person types the part that it names at the end of the text: a key can be incomplete there. */
export function faultView(
  fault: SearchFault | null,
  text: string,
  { focused, quietFor }: Typing,
): FaultView {
  if (fault === null || fault.text !== text) return NONE;
  return focused && quietFor < FAULT_PAUSE_MS && reachesTheEnd(fault)
    ? { _tag: "Waiting", showsIn: FAULT_PAUSE_MS - quietFor }
    : { _tag: "Shown", fault };
}
