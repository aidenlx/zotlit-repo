import type { AcceptedEntry } from "#pins.ts";

/** A worker script, the Lua filter or a Language Pack of a ZotLit or ZotLit Reader build: its text, or the pin of the Pack Entry that holds it. A production build pins an entry; a development build holds the text, unless `ZOTLIT_PACK_SCRIPTS=1`. */
export type PackScript =
  | { readonly kind: "inline"; readonly text: string }
  | { readonly kind: "pack"; readonly entry: AcceptedEntry };
