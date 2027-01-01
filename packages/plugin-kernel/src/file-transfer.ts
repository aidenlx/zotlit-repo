import { Context } from "effect";

/** The size check observes the final route. A later GET, including each redirect, must still meet its streaming requirement. */
export const FileTransfer = Context.Reference<
  | { readonly kind: "probe"; readonly route: (streams: boolean) => void }
  | { readonly kind: "stream" }
  | undefined
>("zotlit/http/FileTransfer", { defaultValue: () => undefined });
