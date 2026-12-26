import type { Effect, Stream } from "effect";
import { Context } from "effect";

import type { CloudTextProblem } from "@zotlit/obsidian-kit/cloud-pdf-texts.ts";
import type { DeviceStorageError } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";

export type StartRefusal = Extract<
  CloudTextProblem,
  "no-plan" | "no-zotero" | "library-too-large"
>;

export type PdfTextSyncState =
  | {
      readonly _tag: "Off";
      readonly because: "sync-ended" | "deleted" | StartRefusal | null;
    }
  | {
      readonly _tag: "Waiting";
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
      readonly notKept: number;
    }
  | { readonly _tag: "Failed"; readonly problem: CloudTextProblem }
  | { readonly _tag: "Purging" }
  | { readonly _tag: "PurgeFailed"; readonly problem: CloudTextProblem };

export class PdfTextSync extends Context.Service<
  PdfTextSync,
  {
    readonly signedIn: Effect.Effect<boolean>;
    readonly state: Effect.Effect<PdfTextSyncState>;
    readonly changes: Stream.Stream<PdfTextSyncState>;
    readonly turnOn: Effect.Effect<void, DeviceStorageError>;
    readonly turnOffAndDeleteTexts: Effect.Effect<void, DeviceStorageError>;
  }
>()("zotlit/pdf-text/PdfTextSync") {}
