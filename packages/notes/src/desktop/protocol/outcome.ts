import type {
  BatchUpdateResult,
  runBatchUpdateAll,
} from "#desktop/note-feature/update-batch.ts";
import type {
  BatchImportResult,
  runBatchImportAll,
} from "#desktop/note-import/batch-import.ts";
import type { Effect, Exit } from "effect";
import { Data } from "effect";

import type { LinkOutcomeVariants } from "@zotlit/plugin-services/obsidian/protocol/outcome.ts";

type BatchUpdateFailure = Effect.Error<ReturnType<typeof runBatchUpdateAll>>;
type BatchImportFailure = Effect.Error<ReturnType<typeof runBatchImportAll>>;

export type NoteLinkOutcome = Data.TaggedEnum<
  LinkOutcomeVariants & {
    UnknownProfile: { readonly text: string };
    UpdateMany: {
      readonly exit: Exit.Exit<BatchUpdateResult, BatchUpdateFailure>;
    };
    UpdateAll: {
      readonly exit: Exit.Exit<BatchUpdateResult, BatchUpdateFailure>;
    };
    ImportNotes: {
      readonly exit: Exit.Exit<BatchImportResult, BatchImportFailure>;
    };
    ImportAllNotes: {
      readonly exit: Exit.Exit<BatchImportResult, BatchImportFailure>;
    };
  }
>;

export const NoteLinkOutcome = Data.taggedEnum<NoteLinkOutcome>();
