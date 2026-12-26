import type { Effect, Stream } from "effect";
import { Context } from "effect";

import type { CloudTextProblem } from "@zotlit/obsidian-kit/cloud-pdf-texts.ts";
import type { DeviceStorageError } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";

/** The person chose the sync on this computer in each state but Off. */
export type PdfTextSyncState =
  | {
      readonly _tag: "Off";
      /** What turned it off since the start: the deletion that the person asked for, the end of the sync in ZotLit Cloud ("off"), or the refusal of a new one. */
      readonly because: CloudTextProblem | "deleted" | null;
    }
  | {
      readonly _tag: "Waiting";
      /** The answer of ZotLit Cloud, a text of a PDF, or the copy of the Zotero library. */
      readonly for: "answer" | "texts" | "library";
    }
  | {
      readonly _tag: "Uploading";
      readonly done: number;
      readonly total: number;
    }
  | {
      readonly _tag: "Ready";
      readonly inCloud: number;
      readonly notInCopy: number;
      /** PDFs whose text ZotLit Cloud refuses, such as a very long one. */
      readonly notKept: number;
    }
  | { readonly _tag: "Failed"; readonly problem: CloudTextProblem }
  | { readonly _tag: "Purging" }
  | { readonly _tag: "PurgeFailed"; readonly problem: CloudTextProblem };

export class PdfTextSync extends Context.Service<
  PdfTextSync,
  {
    /** False with no ZotLit Cloud in this build. */
    readonly signedIn: Effect.Effect<boolean>;
    readonly state: Effect.Effect<PdfTextSyncState>;
    readonly changes: Stream.Stream<PdfTextSyncState>;
    readonly turnOn: Effect.Effect<void, DeviceStorageError>;
    /** Sends nothing more, and deletes each text in ZotLit Cloud. */
    readonly turnOff: Effect.Effect<void, DeviceStorageError>;
  }
>()("zotlit/pdf-text/PdfTextSync") {}
