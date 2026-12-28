import type { MissingPermission } from "#core/annotation-repository/capability.ts";
import type {
  TagDraft,
  TextFieldDraft,
  WriteConflict,
  WriteFailure,
} from "#core/annotation-repository/write-state.ts";
import type {
  TooLong,
  UnsentStatus,
} from "#core/unsent-annotation/delivery.ts";
import type { QuestionField, Refusal } from "#core/unsent-annotation/model.ts";

import type { SendCondition } from "@zotlit/plugin-services/core/library-source/send-condition.ts";

import type {
  LibraryFacts,
  LibraryState,
  MarkFacts,
  MarkState,
  NewMarkFacts,
  PdfSummary,
  ReaderState,
  ReasonOf,
  Remedy,
  Severity,
  StateName,
} from "./model.ts";

import { QUESTION_FIELDS } from "#core/unsent-annotation/question.ts";

const SEVERITY = {
  saved: "silent",
  locked: "silent",
  waiting: "passive",
  "read-only": "passive",
  "zotero-unavailable": "passive",
  decision: "action",
  "needs-permission": "action",
  "cannot-save": "action",
  "not-kept": "action",
} satisfies Record<StateName, Severity>;

const PRECEDENCE = [
  "not-kept",
  "decision",
  "needs-permission",
  "cannot-save",
  "zotero-unavailable",
  "waiting",
  "locked",
] satisfies MarkState["state"][];

const stateOf = <S extends StateName>(
  state: S,
  reason: ReasonOf[S],
  remedy: Remedy = "none",
): ReaderState<S> => ({ state, severity: SEVERITY[state], reason, remedy });

const SAVED = stateOf("saved", null);

const decision = (reason: ReasonOf["decision"]) =>
  stateOf("decision", reason, "decide");

const WAITS_FOR = {
  ready: "sending",
  offline: "offline",
  paused: "paused",
} satisfies Record<SendCondition["kind"], ReasonOf["waiting"]["kind"]>;

const SENDING = stateOf("waiting", { kind: "sending", since: null });

export function markStateOf(facts: MarkFacts): MarkState {
  const { unsent, hidden, lock } = facts;
  const found: (MarkState | null)[] = [
    unsent && unsentState(unsent, facts),
    mutationState(facts),
    draftState(facts),
    hidden ? stateOf("zotero-unavailable", { kind: "server-changed" }) : null,
    lock && lockState(lock.reason),
  ];
  for (const name of PRECEDENCE) {
    const first = found.find((state) => state?.state === name);
    if (first) return first;
  }
  return SAVED;
}

function typedFieldsOf(draft: NewMarkFacts): ReasonOf["not-kept"]["fields"] {
  if (draft.kind === "text") return ["text"];
  return draft.hasComment ? ["comment"] : [];
}

/** `null`: the user still works on it. */
export function draftStateOf(
  draft: NewMarkFacts,
): ReaderState<"not-kept" | "waiting"> | null {
  switch (draft.step) {
    case "refused":
      return stateOf(
        "not-kept",
        { fields: typedFieldsOf(draft), cause: null },
        "save-again",
      );
    case "saving":
      return SENDING;
    case "typing":
    case "writing":
    case "adjusting":
      return null;
  }
}

export function libraryStateOf(facts: LibraryFacts): LibraryState {
  const refused = capabilityState(facts);
  if (refused) return refused;
  const { send } = facts;
  if (!send || send.kind === "ready") return SAVED;
  return stateOf("waiting", { kind: WAITS_FOR[send.kind], since: null });
}

const NEEDS_OWN_STEP: readonly StateName[] = [
  "decision",
  "cannot-save",
  "not-kept",
];

export function summaryOf(
  given: readonly { readonly key: string; readonly state: MarkState | null }[],
  library: LibraryState,
): PdfSummary {
  const marks = given.flatMap(({ key, state }) =>
    state ? [{ key, state }] : [],
  );
  const all = [...marks.map(({ state }) => state), library];
  const pendingKeys = marks.flatMap(({ key, state }) =>
    NEEDS_OWN_STEP.includes(state.state) ? [key] : [],
  );
  const needsPermission = all.some(({ state }) => state === "needs-permission");
  const waiting = marks.flatMap(({ state }) =>
    state.state === "waiting" ? [state.reason] : [],
  );
  const times = waiting.flatMap(({ since }) => since ?? []);
  return {
    pending: pendingKeys.length + (needsPermission ? 1 : 0),
    pendingKeys,
    waiting: {
      count: waiting.length,
      since: times.length > 0 ? Math.min(...times) : null,
      needsConnection: waiting.some(({ kind }) => kind === "connection"),
    },
    remedies: new Set(
      all.flatMap(({ remedy }) => (remedy === "none" ? [] : [remedy])),
    ),
  };
}

function unsentState(
  unsent: UnsentStatus,
  { where, send }: LibraryFacts,
): MarkState {
  switch (unsent.kind) {
    case "waiting": {
      const { cause, since } = unsent;
      return cause === "connection"
        ? stateOf("waiting", { kind: cause, since }, "reconnect")
        : stateOf("waiting", { kind: WAITS_FOR[send?.kind ?? "ready"], since });
    }
    case "question":
      return decision(unsent.question);
    case "deleted-in-zotero":
      return decision({ kind: "change-vs-delete" });
    case "refused":
      return refusedState(unsent, where);
  }
}

const missingPermissionState = (
  kind: MissingPermission,
  where: LibraryFacts["where"],
) =>
  stateOf(
    "needs-permission",
    { where, kind },
    kind === "my-library-lost" ? "reconnect" : "allow-editing",
  );

function refusedState(
  { refusal, wish }: Extract<UnsentStatus, { kind: "refused" }>,
  where: LibraryFacts["where"],
): MarkState {
  switch (refusal.kind) {
    case "my-library-lost":
    case "no-write-access":
    case "group-lost":
      return missingPermissionState(refusal.kind, where);
    case "too-large":
    case "too-long":
      return stateOf("cannot-save", { ...refusal, wish }, "edit");
    case "library-read-only":
      return stateOf(
        "cannot-save",
        { kind: refusal.kind, wish },
        "check-again",
      );
    case "pdf-not-in-zotero":
    case "invalid":
      return stateOf("cannot-save", { ...refusal, wish }, "check-again");
  }
}

function capabilityState({
  where,
  capability,
}: LibraryFacts): ReaderState<
  "read-only" | "zotero-unavailable" | "needs-permission"
> | null {
  switch (capability.kind) {
    case "writable":
      return capability.missing
        ? missingPermissionState(capability.missing, where)
        : null;
    case "authorization-required":
    case "authorizing":
    case "cooldown":
      return stateOf(
        "needs-permission",
        { where: "desktop", ...capability },
        "allow-editing",
      );
    case "read-only": {
      const { reason } = capability;
      return reason === "library-read-only" || reason === "group-read-only"
        ? stateOf("read-only", { kind: reason })
        : stateOf("zotero-unavailable", { kind: reason });
    }
  }
}

function mutationState(facts: MarkFacts): MarkState | null {
  const { mutation, textDrafts } = facts;
  const asked = Object.entries(textDrafts).flatMap(([field, draft]) =>
    draft?.state.kind === "conflict" ? [field] : [],
  );
  const conflict = mutation.kind === "conflict" ? mutation.conflict : null;
  if (conflict?.write === "delete")
    return decision({ kind: "delete-vs-change", fields: [] });
  const differ: string[] = [...asked, ...(conflict ? fieldsOf(conflict) : [])];
  if (differ.length > 0)
    return decision({
      kind: "change-vs-change",
      fields: QUESTION_FIELDS.filter((field) => differ.includes(field)),
    });
  if (mutation.kind === "pending") return SENDING;
  return mutation.kind === "failed"
    ? failureState(mutation.failure, facts)
    : null;
}

function fieldsOf(conflict: WriteConflict): QuestionField[] {
  switch (conflict.write) {
    case "delete":
      return [];
    case "geometry": {
      const { attempted, fresh } = conflict;
      return attempted.text === undefined || attempted.text === fresh.text
        ? ["position"]
        : ["position", "text"];
    }
    default:
      return [conflict.write];
  }
}

const failedWrite = (
  kind: Exclude<ReasonOf["cannot-save"]["kind"], (Refusal | TooLong)["kind"]>,
) => stateOf("cannot-save", { kind, wish: null }, "check-again");

function failureState(
  failure: WriteFailure,
  facts: LibraryFacts,
): MarkState | null {
  const { capability } = facts;
  switch (failure.kind) {
    case "unknown-outcome":
      return SENDING;
    case "not-found":
      return decision({ kind: "change-vs-delete" });
    case "locked":
    case "position-too-large":
    case "not-stored":
      return null;
    case "invalid-response":
      return capability.kind === "read-only" &&
        capability.reason === "invalid-response"
        ? stateOf("zotero-unavailable", { kind: failure.kind })
        : failedWrite(failure.kind);
    case "conflict":
    case "unknown-annotation":
      return failedWrite(failure.kind);
    case "unauthorized":
    case "denied":
    case "not-confirmed":
    case "not-remembered":
    case "not-saved":
    case "cooldown":
    case "library-read-only":
    case "unreachable":
    case "local-api-disabled":
    case "incompatible-zotero":
    case "server-changed":
    case "db-source": {
      const refused = capabilityState(facts);
      return refused?.state === "read-only"
        ? failedWrite("library-read-only")
        : refused;
    }
  }
}

function draftState({
  textDrafts: { comment, text },
  tagDraft,
  unsent,
  send,
  capability,
  lock,
}: MarkFacts): MarkState | null {
  const isDesktop = send === null;
  const isStopped =
    isDesktop &&
    unsent === null &&
    (capability.kind !== "writable" || lock !== null);
  const typed = [
    { field: "comment", draft: comment, isChanged: hasNewText(comment) },
    { field: "text", draft: text, isChanged: hasNewText(text) },
    { field: "tags", draft: tagDraft, isChanged: hasNewTags(tagDraft) },
  ] as const;
  const open = typed.flatMap(({ field, draft, isChanged }) =>
    isChanged && draft && draft.state.kind !== "conflict"
      ? [{ field, draft }]
      : [],
  );
  const left = open.filter(
    ({ draft }) =>
      draft.state.kind !== "pending" && (isStopped || draft.manualSave),
  );
  if (left.length > 0) {
    const causes = left.flatMap(({ draft: { state } }) =>
      state.kind === "failed" ? [state.failure.kind] : [],
    );
    return stateOf(
      "not-kept",
      { fields: left.map(({ field }) => field), cause: causes[0] ?? null },
      "save-again",
    );
  }
  const awaitsLocalSave = isDesktop && open.length > 0;
  return awaitsLocalSave ? SENDING : null;
}

const hasNewText = (draft: TextFieldDraft | null): boolean =>
  draft !== null && draft.text !== draft.baseline;

const hasNewTags = (draft: TagDraft | null): boolean =>
  draft !== null &&
  new Set(draft.names).symmetricDifference(new Set(draft.baseline)).size > 0;

function lockState(
  reason: NonNullable<MarkFacts["lock"]>["reason"],
): MarkState {
  return reason === "delete-question"
    ? decision({ kind: "delete-vs-change", fields: [] })
    : stateOf("locked", { kind: reason });
}
