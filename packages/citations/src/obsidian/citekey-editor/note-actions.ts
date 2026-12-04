import type { Effect } from "effect";
import { Context, Schema } from "effect";
import type { TFile } from "obsidian";

import type { Item } from "@zotlit/db";

export class CitekeyNoteCreateError extends Schema.TaggedError<
  CitekeyNoteCreateError,
  { readonly brand: unique symbol }
>()("CitekeyNoteCreateError", {
  indexedKey: Schema.String,
  cause: Schema.Defect(),
}) {}

export class CitekeyNoteActions extends Context.Service<
  CitekeyNoteActions,
  {
    pickExisting(notes: readonly TFile[]): TFile | undefined;
    create(item: Item): Effect.Effect<TFile | null, CitekeyNoteCreateError>;
  }
>()("zotlit/citekey-editor/CitekeyNoteActions") {}
