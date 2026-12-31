import type { SendCondition } from "#core/library-source/send-condition.ts";
import type { Array as Arr, Effect, Stream } from "effect";
import { Context } from "effect";

import { toInstant } from "@zotlit/plugin-kernel/worker/effect-clock.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { formatSyncTime } from "./status.ts";
import type { LibrarySourceKind } from "./tag.ts";

export type { SendCondition } from "#core/library-source/send-condition.ts";

export interface UnsentSummary {
  readonly waiting: number;
  readonly notAllowed: number;
  readonly decisions: number;
}

/** The changes for one other Zotero. They wait until ZotLit reads that one again. */
export interface UnsentElsewhere {
  /** A user ID of zotero.org, or the server ID of a database on this computer. */
  readonly target: number | string;
  readonly count: number;
}

export interface AnnotationToOpen {
  readonly attachmentKey: string;
  readonly annotationKey: string;
}

/** A paper with its annotations, or one annotation of a paper that is not here. */
export interface PaperToDecide {
  readonly label: string;
  readonly attachmentKey: string;
  readonly annotationKeys: Arr.NonEmptyReadonlyArray<string>;
}

export interface AccessPrompt {
  readonly reason: string;
  readonly action: string;
}

export interface AnnotationAsking {
  readonly annotationKey: string;
}

export interface UnsentLibraryState {
  readonly source: LibrarySourceKind;
  /** `null`: the number is not known, which is not 0. */
  readonly summary: UnsentSummary | null;
  readonly elsewhere: readonly UnsentElsewhere[];
  readonly access: (AccessPrompt & AnnotationAsking) | null;
  readonly toDecide: readonly PaperToDecide[];
  readonly condition: SendCondition;
}

/** The unsent annotations of the present Zotero account. */
export interface UnsentLeft {
  readonly count: number;
  /** Removes them from this device, also after the account is gone. */
  readonly remove: Effect.Effect<void, Error>;
}

export class UnsentLibrary extends Context.Service<
  UnsentLibrary,
  {
    /** Gives the present state first. */
    readonly changes: Stream.Stream<UnsentLibraryState>;
    readonly open: (annotation: AnnotationToOpen) => Effect.Effect<void>;
    readonly editAccessRequests: Stream.Stream<AnnotationAsking>;
    /**
     * Tells when changes wait for the data that ZotLit reads and Zotero has
     * other data open, one time until Zotero has the first data open again.
     */
    readonly otherDataOpen: Stream.Stream<void>;
    /** Asks the user first. */
    readonly discard: (
      target: UnsentElsewhere["target"],
    ) => Effect.Effect<void, Error>;
    /** `null`: the number is not known, which is not 0. */
    readonly left: Effect.Effect<UnsentLeft | null>;
  }
>()("zotlit/library-source/UnsentLibrary") {}

function waitingLine(
  count: number,
  { source, condition }: UnsentLibraryState,
): string {
  switch (condition.kind) {
    case "ready":
      return m.settings_online_unsent_waiting({ count });
    case "offline":
      return m.settings_online_unsent_offline({ count, source });
    case "paused":
      return m.settings_online_unsent_paused({
        count,
        time: formatSyncTime(toInstant(condition.until)),
      });
  }
}

export function unsentLibraryLines(state: UnsentLibraryState): string[] {
  const { summary, elsewhere } = state;
  if (summary === null) return [m.settings_online_unsent_unknown()];
  const { waiting, notAllowed, decisions } = summary;
  const isNone = waiting + notAllowed + decisions + elsewhere.length === 0;
  return [
    ...(waiting > 0 ? [waitingLine(waiting, state)] : []),
    ...(notAllowed > 0
      ? [m.settings_online_unsent_not_allowed({ count: notAllowed })]
      : []),
    ...(decisions > 0
      ? [m.settings_online_unsent_decisions({ count: decisions })]
      : []),
    ...(isNone ? [m.settings_online_unsent_none()] : []),
  ];
}

export function elsewhereLine(
  source: LibrarySourceKind,
  { target, count }: UnsentElsewhere,
): string {
  if (typeof target === "number")
    return source === "web-api"
      ? m.settings_unsent_other_account({ count })
      : m.settings_unsent_online_library({ count });
  return source === "file"
    ? m.settings_unsent_other_database({ count })
    : m.settings_unsent_this_computer({ count });
}
