import { Schema } from "effect";

export class CompanionNoAnswer extends Schema.TaggedError<
  CompanionNoAnswer,
  { readonly brand: unique symbol }
>()("CompanionNoAnswer", {
  /**
   * - `unreachable`: Zotero is closed, or its folder is unknown.
   * - `refused`: Zotero has no Companion, or another version, or another folder.
   * - `timed-out`: Zotero can still do the work.
   */
  reason: Schema.Literals(["unreachable", "refused", "timed-out"]),
  cause: Schema.optionalKey(Schema.Defect()),
}) {}
