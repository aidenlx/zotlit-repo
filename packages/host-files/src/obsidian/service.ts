import type { Effect } from "effect";
import { Context, Schema } from "effect";

export interface FileToSave {
  /** The name that the user sees first, with its extension. */
  readonly name: string;
  /** The media type. */
  readonly type: string;
  readonly bytes: Uint8Array<ArrayBuffer>;
}

export type SaveOutcome =
  | { readonly kind: "saved"; readonly path: string }
  /** The system asks the user where the file goes, and tells the plugin neither the place nor a cancel. */
  | { readonly kind: "handed-over" };

export class HostFileError extends Schema.TaggedError<
  HostFileError,
  { readonly brand: unique symbol }
>()("HostFileError", {
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return "The host could not save the file";
  }
}

export class HostFiles extends Context.Service<
  HostFiles,
  {
    /**
     * `null` when the user chooses no file. Start it in the handler of the tap,
     * with no async step before it: a host opens its picker only for a tap.
     *
     * @param accept As the `accept` attribute of a file input. It is a hint, so
     *   check the content. Android needs the media type beside the extension.
     */
    choose(accept: string): Effect.Effect<File | null>;
    /** `null` when the user closes the dialog. */
    save(file: FileToSave): Effect.Effect<SaveOutcome | null, HostFileError>;
  }
>()("zotlit/host-files/HostFiles") {}
