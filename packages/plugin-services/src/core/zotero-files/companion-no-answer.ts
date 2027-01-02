import { Schema } from "effect";

export class CompanionNoAnswer extends Schema.TaggedError<
  CompanionNoAnswer,
  { readonly brand: unique symbol }
>()("CompanionNoAnswer", {
  /**
   * - `unreachable`: Zotero is closed, or its folder is unknown.
   * - `refused`: Zotero has no Companion, or another folder, or the token is missing or not valid.
   * - `update-required`: ZotLit in Obsidian is too old for the Companion.
   * - `timed-out`: Zotero can still do the work.
   */
  reason: Schema.Literals([
    "unreachable",
    "refused",
    "update-required",
    "timed-out",
  ]),
  cause: Schema.optionalKey(Schema.Defect()),
}) {}
