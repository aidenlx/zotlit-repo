import { Context } from "effect";

export const ReadRefusalNotice = Context.Reference<boolean>(
  "zotlit/library-source/ReadRefusalNotice",
  { defaultValue: () => false },
);
