import { Context } from "effect";

export const Source = Context.Reference<ReadonlyArray<string>>(
  "@zotlit/zotero-api/Source",
  { defaultValue: () => [] },
);
