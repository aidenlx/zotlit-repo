import type { Array as Arr, DateTime, Effect, Option, Stream } from "effect";
import { Context } from "effect";

import { toInstant } from "@zotlit/plugin-kernel/worker/effect-clock.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { formatSyncTime } from "./status.ts";

export interface UnsentSummary {
  readonly waiting: number;
  readonly notAllowed: number;
  readonly decisions: number;
  /** The annotations of other Zotero accounts. They wait until that account is back. */
  readonly otherAccounts: number;
}

export type SendCondition =
  | { readonly kind: "ready" }
  | { readonly kind: "offline" }
  | { readonly kind: "paused"; readonly until: DateTime.Utc };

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

export interface UnsentLibraryState {
  /** `null`: the number is not known, which is not 0. */
  readonly summary: UnsentSummary | null;
  readonly access: AccessPrompt | null;
  readonly toDecide: readonly PaperToDecide[];
  readonly condition: SendCondition;
}

/** The unsent annotations of the present Zotero account. */
export interface UnsentLeft {
  readonly count: number;
  /** Removes them from this device, also after the account is gone. */
  readonly remove: Effect.Effect<void, Error>;
}

/**
 * What the annotations feature tells about the changes that Zotero does not
 * have yet. `None` on a host that sends no annotations to the online library.
 */
export class UnsentLibrary extends Context.Service<
  UnsentLibrary,
  Option.Option<{
    /** Gives the present state first. */
    readonly changes: Stream.Stream<UnsentLibraryState>;
    readonly open: (annotation: AnnotationToOpen) => Effect.Effect<void>;
    /** `null`: the number is not known, which is not 0. */
    readonly left: Effect.Effect<UnsentLeft | null>;
  }>
>()("zotlit/library-source/UnsentLibrary") {}

function waitingLine(count: number, condition: SendCondition): string {
  switch (condition.kind) {
    case "ready":
      return m.settings_online_unsent_waiting({ count });
    case "offline":
      return m.settings_online_unsent_offline({ count });
    case "paused":
      return m.settings_online_unsent_paused({
        count,
        time: formatSyncTime(toInstant(condition.until)),
      });
  }
}

export function unsentLibraryLines({
  summary,
  condition,
}: UnsentLibraryState): string[] {
  if (summary === null) return [m.settings_online_unsent_unknown()];
  const { waiting, notAllowed, decisions, otherAccounts } = summary;
  return [
    ...(waiting > 0 ? [waitingLine(waiting, condition)] : []),
    ...(notAllowed > 0
      ? [m.settings_online_unsent_not_allowed({ count: notAllowed })]
      : []),
    ...(decisions > 0
      ? [m.settings_online_unsent_decisions({ count: decisions })]
      : []),
    ...(waiting + notAllowed + decisions + otherAccounts === 0
      ? [m.settings_online_unsent_none()]
      : []),
    ...(otherAccounts > 0
      ? [m.settings_online_unsent_other_account({ count: otherAccounts })]
      : []),
  ];
}
