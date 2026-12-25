import type { AcceptedEntry } from "#pins.ts";

/** A worker script of a ZotLit build: its text in a development build, and in a production build the Pack Entry that holds it. */
export type PackScript =
  | { readonly kind: "inline"; readonly text: string }
  | { readonly kind: "pack"; readonly entry: AcceptedEntry };
