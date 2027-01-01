import type { ProfileBindingSettings } from "#obsidian/profile/bindings.ts";
import type { ResolvedLiteratureNoteTemplate } from "#obsidian/template/service.ts";
import { Effect, Schema } from "effect";

import { buildFilenameContext } from "@zotlit/db";
import type { Item, ItemTag, TemplateCollection } from "@zotlit/db";
import { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import { creatorSummary } from "@zotlit/plugin-kernel/item-summary.ts";
import { hasSuffixMarker, joinNotePath } from "@zotlit/templates";

import {
  baseNoteName,
  MAX_SUFFIX_ATTEMPTS,
  noFreeName,
  suffixedNoteName,
} from "#core/note-feature/filename.ts";
import { getProfileBinding } from "#obsidian/profile/bindings.ts";
import { Template } from "#obsidian/template/service.ts";

export class NotePathUnavailable extends Schema.TaggedError<
  NotePathUnavailable,
  { readonly brand: unique symbol }
>()("NotePathUnavailable", {
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

const unavailable = (cause: unknown) =>
  NotePathUnavailable.make({
    message: Error.isError(cause) ? cause.message : String(cause),
    cause,
  });

export type NoteNameDocument = Pick<
  ResolvedLiteratureNoteTemplate,
  "renderFilename"
>;

export const renderDocumentFilename = (
  document: NoteNameDocument,
  data: object,
) =>
  Effect.try({ try: () => document.renderFilename(data), catch: unavailable });

export const resolveRenderedNotePath = Effect.fnUntraced(function* (
  folder: string,
  rendered: string,
  reserved?: ReadonlySet<string>,
) {
  const vault = yield* Vault;
  const name = (resolve: () => string) =>
    Effect.try({ try: resolve, catch: unavailable });
  const pathOf = (rel: string) =>
    vault.underHeldParent(joinNotePath(folder, rel));
  const taken = (path: string) =>
    reserved?.has(path) === true
      ? Effect.succeed(true)
      : Effect.map(vault.getAbstractFileByPath(path), (file) => file !== null);
  const base = yield* name(() => baseNoteName(rendered));
  const path = yield* pathOf(base);
  if (!hasSuffixMarker(rendered) || !(yield* taken(path))) return { path };
  for (let attempt = 0; attempt < MAX_SUFFIX_ATTEMPTS; attempt++) {
    const suffixed = yield* name(() => suffixedNoteName(rendered)).pipe(
      Effect.flatMap((rel) => pathOf(rel)),
    );
    if (!(yield* taken(suffixed))) return { path: suffixed };
  }
  return yield* unavailable(noFreeName(base));
});

export const resolveNotePath = Effect.fnUntraced(function* (
  item: Item,
  options: {
    itemTags: readonly ItemTag[];
    itemCollections: readonly TemplateCollection[];
    settings: ProfileBindingSettings;
    document?: NoteNameDocument;
    reservedPaths?: ReadonlySet<string>;
  },
) {
  const data = buildFilenameContext({
    item,
    tags: options.itemTags,
    collections: options.itemCollections,
    authorsShort: creatorSummary,
  });
  const rendered = options.document
    ? yield* renderDocumentFilename(options.document, data)
    : yield* (yield* Template).renderFilename(data);
  return yield* resolveRenderedNotePath(
    getProfileBinding(options.settings, "note.literature-folder"),
    rendered,
    options.reservedPaths,
  );
});
