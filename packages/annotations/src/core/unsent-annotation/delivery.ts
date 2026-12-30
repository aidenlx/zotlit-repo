import { Equal } from "effect";

import type {
  AccessAnswer,
  EditAccess,
  LibraryAccess,
  OnlineAccess,
} from "@zotlit/plugin-services/core/library-source/access.ts";
import { libraryPath } from "@zotlit/plugin-services/core/zotero-local-api/wire.ts";
import { parseIndexedKey } from "@zotlit/zotero-types/keys";

import type { Exchange } from "./answers.ts";
import type {
  NextStep,
  OpenQuestion,
  Refusal,
  UnsentAnnotation,
} from "./model.ts";
import { copyOf, nextStep, tooLongField } from "./model.ts";
import { questionOf } from "./question.ts";
import type { LimitedField } from "./stored-form.ts";

/** A group ID, or `null` for My Library. */
type LibraryID = number | null;

export interface LocalAccess {
  readonly kind: "local";
  readonly serverID: string;
  readonly authorized: boolean;
  readonly readOnlyLibraries: readonly string[];
}

export type SenderAnswer = Omit<AccessAnswer, "access"> & {
  readonly access: EditAccess | LocalAccess;
};

/** In memory, with one owner: `sender.ts`. */
export interface SenderState {
  readonly answer: SenderAnswer;
  /** All requests wait. */
  readonly line: {
    readonly why: "offline" | "busy";
    readonly until: number;
  } | null;
  readonly lineTries: number;
  readonly pace: ReadonlyMap<string, Pace>;
  /** Zotero refused a request that the access allows. The value: the `serial` then. */
  readonly doubts: ReadonlyMap<LibraryID, number>;
}

interface Pace {
  readonly dueAt: number;
  readonly tries: number;
  /** The `serial` at the last change by the user. */
  readonly changedUnder: number;
}

export const senderStart = (answer: SenderAnswer): SenderState => ({
  answer,
  line: null,
  lineTries: 0,
  pace: new Map(),
  doubts: new Map(),
});

export type Where = Pick<UnsentAnnotation, "key" | "attachmentKey">;

const libraryOf = ({
  attachmentKey,
}: Pick<Where, "attachmentKey">): LibraryID =>
  parseIndexedKey(attachmentKey)?.groupID ?? null;

export interface AccessRefusal {
  readonly kind:
    | "no-write-access"
    | "my-library-lost"
    | "group-lost"
    | "library-read-only";
}

export type LibraryWord =
  | "open"
  | "unknown"
  | "key-problem"
  | AccessRefusal["kind"];

function givenIn(
  library: LibraryID,
  access: OnlineAccess | LocalAccess,
): LibraryAccess | undefined {
  if (!("kind" in access))
    return library === null ? access.library?.access : access.groups[library];
  if (!access.authorized) return "no-permission";
  const isReadOnly = access.readOnlyLibraries.includes(
    libraryPath({ groupID: library }),
  );
  return isReadOnly ? "group-read-only" : "edit";
}

/** A read needs no right to edit, so a lost answer is read in a closed library too. */
function closedTo(
  step: NextStep | null,
  access: OnlineAccess | LocalAccess,
  library: LibraryID,
): AccessRefusal["kind"] | null {
  const given = givenIn(library, access);
  if (given === "edit" || (given && step === "read")) return null;
  if (given === "no-permission") return "no-write-access";
  if (library === null) return "my-library-lost";
  return given ? "library-read-only" : "group-lost";
}

export function libraryWordOf(
  access: EditAccess | LocalAccess,
  library: LibraryID,
  step: NextStep | null = "save",
): LibraryWord {
  if (access.kind === "blocked") return "key-problem";
  if (access.kind === "unknown") return "unknown";
  const rights = access.kind === "local" ? access : access.access;
  return closedTo(step, rights, library) ?? "open";
}

/** After a change by the user or a refusal, "not allowed" shows only when Zotero says it again. */
export function wordOf(
  { answer: { access, serial }, pace, doubts }: SenderState,
  record: UnsentAnnotation,
): LibraryWord {
  if (access.kind === "local" && access.serverID !== record.target)
    return "unknown";
  const library = libraryOf(record);
  const word = libraryWordOf(access, library, nextStep(record));
  if (word === "key-problem" || word === "unknown") return word;
  const isChanged = pace.get(record.key)?.changedUnder === serial;
  if (word !== "open") return isChanged ? "unknown" : word;
  const doubt = doubts.get(library);
  if (doubt === serial) return "unknown";
  return doubt === undefined || isChanged ? "open" : "no-write-access";
}

export type Todo =
  | {
      readonly kind: "request";
      readonly step: NextStep;
      readonly record: UnsentAnnotation;
    }
  | { readonly kind: "check-access"; readonly record: UnsentAnnotation }
  /** `null`: until something changes. */
  | { readonly kind: "wait"; readonly until: number | null };

/** `records`: those of the present account. At an equal `dueAt`, the first one goes. */
export function nextTodo(
  records: readonly UnsentAnnotation[],
  sender: SenderState,
  now: number,
): Todo {
  if (sender.line && sender.line.until > now)
    return { kind: "wait", until: sender.line.until };
  let first: { readonly dueAt: number; readonly todo: Todo } | null = null;
  for (const record of records) {
    const step = nextStep(record);
    const word = wordOf(sender, record);
    if (!step || (word !== "open" && word !== "unknown")) continue;
    const dueAt = sender.pace.get(record.key)?.dueAt ?? 0;
    if (first && first.dueAt <= dueAt) continue;
    const todo: Todo =
      word === "open"
        ? { kind: "request", step, record }
        : { kind: "check-access", record };
    first = { dueAt, todo };
  }
  if (first && first.dueAt <= now) return first.todo;
  return { kind: "wait", until: first?.dueAt ?? null };
}

/** A write arrived up to 400 ms after its connection broke, in a test of Zotero 10. */
export const LOCAL_WRITE_ARRIVES_WITHIN_MS = 2000;

const UNCHANGED_BEFORE_SEND_MS = 1000;

export const touched = (
  sender: SenderState,
  { key }: Where,
  now: number,
): SenderState => ({
  ...sender,
  pace: new Map(sender.pace).set(key, {
    dueAt: now + UNCHANGED_BEFORE_SEND_MS,
    tries: 0,
    changedUnder: sender.answer.serial,
  }),
});

/** The user or the network came back. */
export const woken = (sender: SenderState): SenderState => ({
  ...sender,
  line: sender.line?.why === "offline" ? null : sender.line,
  doubts: new Map(),
});

/** An equal answer confirms a doubt. Another right or another key ends it. */
export function told(sender: SenderState, answer: SenderAnswer): SenderState {
  const { access, era } = sender.answer;
  const isSame = era === answer.era && Equal.equals(access, answer.access);
  const next = woken({ ...sender, answer });
  return isSame ? { ...next, doubts: sender.doubts } : next;
}

interface Timing {
  readonly now: number;
  /** The time that Zotero asks for. */
  readonly pauseMs: number | null;
}

/** The delays of Zotero's own client after a 429 with no `Retry-After`. */
const DELAYS_MS = [30_000, 60_000, 300_000];
const delayOf = (tries: number) =>
  DELAYS_MS[Math.min(tries, DELAYS_MS.length - 1)]!;

const held = (
  sender: SenderState,
  why: "offline" | "busy",
  { now, pauseMs }: Timing,
): SenderState => ({
  ...sender,
  line: { why, until: now + (pauseMs ?? delayOf(sender.lineTries)) },
  lineTries: sender.lineTries + 1,
});

const reached = (
  sender: SenderState,
  { now, pauseMs }: Timing,
): SenderState => ({
  ...sender,
  line: pauseMs === null ? null : { why: "busy", until: now + pauseMs },
  lineTries: 0,
});

/** A change by the user during the request can have a later `dueAt`: that one stays. */
function paced(
  sender: SenderState,
  { key }: Where,
  { dueAt, tries }: Pick<Pace, "dueAt" | "tries">,
): SenderState {
  const before = sender.pace.get(key);
  return {
    ...sender,
    pace: new Map(sender.pace).set(key, {
      dueAt: Math.max(before?.dueAt ?? 0, dueAt),
      tries,
      changedUnder: before?.changedUnder ?? -1,
    }),
  };
}

const triesOf = ({ pace }: SenderState, { key }: Where) =>
  pace.get(key)?.tries ?? 0;

export function checked(
  sender: SenderState,
  { record, answer }: { record: Where; answer: SenderAnswer | null },
  timing: Timing,
): SenderState {
  if (answer) return told(reached(sender, timing), answer);
  const tries = triesOf(sender, record);
  const behind = paced(sender, record, { dueAt: timing.now, tries });
  return held(behind, "offline", timing);
}

export function learned(
  sender: SenderState,
  sent: Exchange & {
    readonly record: Where;
    /** The `serial` when the request left. */
    readonly under: number;
    readonly arrivesWithinMs: number;
  },
  timing: Timing,
): SenderState {
  const { record, under, answer } = sent;
  const { now, pauseMs } = timing;
  const tries = triesOf(sender, record);
  const later = now + Math.max(pauseMs ?? 0, delayOf(tries));
  const behind = (dueAt: number, next = tries) =>
    paced(sender, record, { dueAt, tries: next });
  switch (answer.kind) {
    case "offline": {
      const arrived = sent.step === "read" ? now : now + sent.arrivesWithinMs;
      return held(behind(arrived), "offline", timing);
    }
    case "busy":
      return held(behind(later, tries + 1), "busy", timing);
    case "failed":
      return reached(behind(later, tries + 1), timing);
    case "other-version": {
      // The first one is usual: a computer changed the annotation.
      const wait = tries === 0 ? 0 : delayOf(tries - 1);
      return reached(behind(now + wait, tries + 1), timing);
    }
    case "forbidden": {
      const next = reached(behind(now), timing);
      const { serial } = sender.answer;
      // An answer that came since the request left knows better.
      if (under !== serial) return next;
      const doubts = new Map(sender.doubts).set(libraryOf(record), serial);
      return { ...next, doubts };
    }
    case "item":
    case "no-item":
    case "unchanged":
    case "refused": {
      const doubts = new Map(sender.doubts);
      doubts.delete(libraryOf(record));
      // A read alone does not end the tries: the save after it can fail again.
      const next = behind(0, sent.step === "read" ? tries : 0);
      return { ...reached(next, timing), doubts };
    }
  }
}

export interface TooLong {
  readonly kind: "too-long";
  readonly field: LimitedField;
}

export type Obstacle = Refusal | AccessRefusal | TooLong;

export type UnsentStatus = {
  readonly onlyCopy: boolean;
  /** No answer came, so no text can say that Zotero does not have it. */
  readonly mayHaveArrived: boolean;
} & (
  | {
      readonly kind: "waiting";
      readonly cause?: "connection";
      readonly since: number | null;
    }
  | { readonly kind: "question"; readonly question: OpenQuestion }
  | { readonly kind: "deleted-in-zotero" }
  | {
      readonly kind: "refused";
      readonly refusal: Obstacle;
      readonly wish: "save" | "delete";
    }
);

/** `null`: Zotero needs nothing more. */
export function statusOf(
  record: UnsentAnnotation,
  word: LibraryWord,
): UnsentStatus | null {
  const { wish, delivery, unsentSince: since } = record;
  const about = {
    onlyCopy: copyOf(record) === null,
    mayHaveArrived: delivery.kind === "unanswered",
  };
  if (wish.kind === "deleted-there")
    return { ...about, kind: "deleted-in-zotero" };
  const question = questionOf(record);
  if (question) return { ...about, kind: "question", question };
  const refused = (refusal: Obstacle): UnsentStatus => ({
    ...about,
    kind: "refused",
    refusal,
    wish: wish.kind === "delete" ? "delete" : "save",
  });
  if (delivery.kind === "refused") return refused(delivery.refusal);
  const field = tooLongField(record);
  if (!field && nextStep(record) === null) return null;
  switch (word) {
    case "open":
    case "unknown":
      if (field) return refused({ kind: "too-long", field });
      return { ...about, kind: "waiting", since };
    case "key-problem":
      return { ...about, kind: "waiting", cause: "connection", since };
    default:
      return refused({ kind: word });
  }
}

export const isTurnedDown = (
  record: UnsentAnnotation,
  word: LibraryWord,
): boolean => statusOf(record, word)?.kind === "refused";

export const turnedDownBeside = (
  pdf: Pick<Where, "attachmentKey">,
  accountRecords: readonly UnsentAnnotation[],
  sender: SenderState,
): UnsentAnnotation[] =>
  accountRecords.filter(
    (record) =>
      libraryOf(record) === libraryOf(pdf) &&
      isTurnedDown(record, wordOf(sender, record)),
  );

const ASKS_FOR_ACCESS: readonly string[] = [
  "no-write-access",
  "my-library-lost",
  "group-lost",
] satisfies readonly AccessRefusal["kind"][];
const QUESTIONS: readonly string[] = [
  "question",
  "deleted-in-zotero",
] satisfies readonly UnsentStatus["kind"][];

export const asksForAccess = (status: UnsentStatus): boolean =>
  status.kind === "refused" && ASKS_FOR_ACCESS.includes(status.refusal.kind);

/** By annotation key: the kind of the question or refusal that its last notice told. */
export type Announced = ReadonlyMap<string, string>;

export function newsOf(
  before: Announced,
  statuses: ReadonlyMap<string, UnsentStatus>,
): { readonly announced: Announced; readonly tell: readonly string[] } {
  const announced = new Map<string, string>();
  const tell: string[] = [];
  let hasAsked = [...before.values()].some((kind) =>
    ASKS_FOR_ACCESS.includes(kind),
  );
  for (const [key, status] of statuses) {
    const last = before.get(key);
    if (status.kind === "waiting") {
      if (last && !QUESTIONS.includes(last)) announced.set(key, last);
      continue;
    }
    const kind = status.kind === "refused" ? status.refusal.kind : status.kind;
    announced.set(key, kind);
    const asks = asksForAccess(status);
    if (kind === last || (asks && hasAsked)) continue;
    if (asks) hasAsked = true;
    tell.push(key);
  }
  return { announced, tell };
}
