import type {
  EditingCapability,
  MissingPermission,
} from "#core/annotation-repository/capability.ts";
import type {
  AnnotationLock,
  LockReason,
} from "#core/annotation-repository/lock.ts";
import type {
  AnnotationState,
  TextField,
  WriteFailure,
} from "#core/annotation-repository/write-state.ts";
import type { TooLong } from "#core/unsent-annotation/delivery.ts";
import type { OpenQuestion, Refusal } from "#core/unsent-annotation/model.ts";

import type { SendCondition } from "@zotlit/plugin-services/core/library-source/send-condition.ts";

export interface LibraryFacts {
  readonly where: "online" | "desktop";
  readonly capability: EditingCapability;
  /** `null`: the old writer of the desktop, which stores no change. */
  readonly send: SendCondition | null;
}

export interface MarkFacts
  extends LibraryFacts, Readonly<Omit<AnnotationState, "gone">> {
  readonly lock: AnnotationLock | null;
}

export type NewMarkFacts =
  | {
      readonly kind: "highlight";
      readonly step: "writing" | "adjusting" | "saving" | "refused";
      readonly hasComment: boolean;
    }
  | { readonly kind: "text"; readonly step: "typing" | "saving" | "refused" };

type ReadOnlyReason = Extract<
  EditingCapability,
  { kind: "read-only" }
>["reason"];
type LibraryReadOnly = "library-read-only" | "group-read-only";

type DesktopRefusal = Extract<
  WriteFailure["kind"],
  "conflict" | "invalid-response" | "unknown-annotation"
>;

export interface ReasonOf {
  saved: null;
  locked: { readonly kind: Exclude<LockReason, "delete-question"> };
  waiting: {
    /** `paused`: Zotero is busy, and ZotLit tries again by itself. */
    readonly kind: "offline" | "paused" | "connection" | "sending";
    /** Epoch milliseconds of the oldest unsent change. `null`: not stored, as on the local Zotero and for the library. */
    readonly since: number | null;
  };
  "read-only": { readonly kind: LibraryReadOnly };
  "zotero-unavailable": {
    readonly kind: Exclude<ReadOnlyReason, LibraryReadOnly>;
  };
  decision: OpenQuestion | { readonly kind: "change-vs-delete" };
  "needs-permission":
    | {
        readonly where: LibraryFacts["where"];
        readonly kind: MissingPermission;
      }
    | ({ readonly where: "desktop" } & Exclude<
        EditingCapability,
        { kind: "writable" | "read-only" }
      >);
  "cannot-save": (
    | Refusal
    | TooLong
    | { readonly kind: "library-read-only" | DesktopRefusal }
  ) & {
    /** `null`: the desktop does not tell. */
    readonly wish: "save" | "delete" | null;
  };
  "not-kept": {
    readonly fields: readonly (TextField | "tags")[];
    /** `null`: the save did not start, or the mark is new and does not tell. */
    readonly cause: WriteFailure["kind"] | null;
  };
}

export type StateName = keyof ReasonOf;

export type Severity = "silent" | "passive" | "action";

export type Remedy =
  | "reconnect"
  | "allow-editing"
  | "decide"
  | "check-again"
  | "edit"
  | "save-again"
  | "none";

export type ReaderState<S extends StateName = StateName> = {
  [Name in S]: {
    readonly state: Name;
    readonly severity: Severity;
    readonly reason: ReasonOf[Name];
    readonly remedy: Remedy;
  };
}[S];

export type MarkState = ReaderState<Exclude<StateName, "read-only">>;

export type LibraryState = ReaderState<
  "saved" | "waiting" | "read-only" | "zotero-unavailable" | "needs-permission"
>;

export interface PdfSummary {
  /** The marks of `pendingKeys`, plus one for all missing permissions. */
  readonly pending: number;
  /** The marks that need a step of their own, in the order of the caller. */
  readonly pendingKeys: readonly string[];
  readonly waiting: {
    readonly count: number;
    readonly since: number | null;
    readonly needsConnection: boolean;
  };
  readonly remedies: ReadonlySet<Exclude<Remedy, "none">>;
}
