import { Schema } from "effect";

import { formatErrorMessage } from "@zotlit/obsidian-kit/toast.ts";

export class ObsidianViewFailed extends Schema.TaggedError<
  ObsidianViewFailed,
  { readonly brand: unique symbol }
>()("ObsidianViewFailed", {
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return formatErrorMessage(this.cause);
  }
}
