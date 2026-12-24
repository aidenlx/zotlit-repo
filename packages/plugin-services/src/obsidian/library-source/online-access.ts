import type { WebApiAccess } from "#core/attachment-file/zotero-storage.ts";
import type { Redacted, Scope } from "effect";
import {
  Effect,
  Equal,
  Option,
  PubSub,
  Record,
  Schema,
  Stream,
  SubscriptionRef,
} from "effect";

import type { DeviceStorage } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import type { GroupRoles, KeyDescription } from "@zotlit/zotero-api";
import type { WebSyncStatus } from "@zotlit/zotero-reads/contract/web-worker-rpc.ts";

import type { KeyProblem, OnlineLibraryStatus } from "./status.ts";
import { accessProblemText } from "./status.ts";

export const ONLINE_ACCESS_KEY = "zotlit-online-library-access";

export const LibraryAccess = Schema.Literals([
  "edit",
  "no-permission",
  "group-read-only",
]);
export type LibraryAccess = typeof LibraryAccess.Type;

export const OnlineAccess = Schema.Struct({
  userID: Schema.Int,
  library: Schema.NullOr(
    Schema.Struct({ access: LibraryAccess, notes: Schema.Boolean }),
  ),
  groups: Schema.Record(Schema.String, LibraryAccess),
});
export type OnlineAccess = typeof OnlineAccess.Type;

export type EditAccess =
  | { readonly kind: "unknown" }
  | { readonly kind: "known"; readonly access: OnlineAccess }
  | { readonly kind: "blocked"; readonly problem: string };

export interface AccessAnswer {
  readonly access: EditAccess;
  /** Grows with each answer, also with an equal one. */
  readonly serial: number;
  /** Grows with each new key, and with each sync that has a new or changed group. */
  readonly era: number;
}

export type SettledAccess = Exclude<EditAccess, { readonly kind: "unknown" }>;

const storedAccess = Schema.decodeUnknownOption(OnlineAccess);

export function onlineAccessOf(
  { userID, access: { user, groups = {} } }: KeyDescription,
  memberOf: readonly GroupRoles[],
): OnlineAccess {
  const given = (write: boolean | undefined): LibraryAccess =>
    write ? "edit" : "no-permission";
  const inGroup = (id: number, right: "library" | "write") =>
    groups["all"]?.[right] || groups[id]?.[right];
  const canEdit = ({ owner, admins, libraryEditing }: GroupRoles["data"]) =>
    libraryEditing === "members" ||
    owner === userID ||
    admins?.includes(userID) === true;
  return {
    userID,
    library: user?.library
      ? { access: given(user.write), notes: user.notes === true }
      : null,
    groups: Object.fromEntries(
      memberOf
        .filter(({ id }) => inGroup(id, "library"))
        .map(({ id, data }) => [
          id,
          canEdit(data) ? given(inGroup(id, "write")) : "group-read-only",
        ]),
    ),
  };
}

export function editingGiven({
  library,
  groups,
}: OnlineAccess): "all" | "some" | "none" {
  const open = [...(library ? [library.access] : []), ...Object.values(groups)];
  if (!open.includes("edit")) return "none";
  return open.includes("no-permission") ? "some" : "all";
}

export class OnlineAccessUnread extends Schema.TaggedError<
  OnlineAccessUnread,
  { readonly brand: unique symbol }
>()("OnlineAccessUnread", {
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

export interface OnlineAccessPorts {
  readonly read: (
    access: WebApiAccess,
  ) => Effect.Effect<OnlineAccess | "key-refused", OnlineAccessUnread>;
  readonly openKeySettings: Effect.Effect<void>;
}

export interface OpenLibrary {
  readonly status: OnlineLibraryStatus;
  readonly key: Redacted.Redacted<string> | null;
  readonly consentedUserID: number | null;
}

interface KeyFact {
  readonly key: Redacted.Redacted<string> | "stored-without-key";
  readonly access: OnlineAccess | "key-refused";
}
type HeldFact = KeyFact & Pick<AccessAnswer, "serial" | "era">;

const isAbout = (
  { key, consentedUserID }: OpenLibrary,
  fact: KeyFact,
): boolean =>
  fact.key === "stored-without-key"
    ? fact.access !== "key-refused" && fact.access.userID === consentedUserID
    : key === null || Equal.equals(fact.key, key);

function keyProblemOf(
  { access }: KeyFact,
  { consentedUserID }: OpenLibrary,
): KeyProblem | null {
  if (access === "key-refused") return "key-invalid";
  if (consentedUserID !== null && access.userID !== consentedUserID)
    return "account-changed";
  const { library, groups } = access;
  return library || Object.keys(groups).length > 0 ? null : "no-access";
}

function editAccessOf(library: OpenLibrary, held: KeyFact | null): EditAccess {
  const fact = held && isAbout(library, held) ? held : null;
  const keyProblem = fact && keyProblemOf(fact, library);
  const problem = accessProblemText(library.status, keyProblem);
  if (problem !== null) return { kind: "blocked", problem };
  return fact && fact.access !== "key-refused" && !keyProblem
    ? { kind: "known", access: fact.access }
    : { kind: "unknown" };
}

export const makeOnlineAccess = Effect.fnUntraced(function* (deps: {
  readonly ports: OnlineAccessPorts;
  readonly storage: DeviceStorage["Service"];
  readonly library: Effect.Effect<OpenLibrary>;
  readonly libraryChanges: Stream.Stream<OpenLibrary>;
  readonly webApi: Effect.Effect<WebApiAccess | null>;
  readonly renewWebApi: (
    refused: WebApiAccess,
  ) => Effect.Effect<WebApiAccess | null>;
  readonly sync: Effect.Effect<void>;
}): Effect.fn.Return<
  {
    readonly current: Effect.Effect<EditAccess>;
    readonly changes: Stream.Stream<EditAccess>;
    readonly answers: Stream.Stream<AccessAnswer>;
    readonly read: Effect.Effect<KeyFact | null>;
    readonly check: Effect.Effect<AccessAnswer | null>;
    readonly follow: Effect.Effect<void>;
    markRefused(key: OpenLibrary["key"]): Effect.Effect<void>;
  },
  never,
  Scope.Scope
> {
  const { ports, storage } = deps;
  const stored = yield* storage.load(ONLINE_ACCESS_KEY).pipe(
    Effect.map((raw) => storedAccess(raw)),
    Effect.orElseSucceed(() => Option.none<OnlineAccess>()),
  );
  const held = yield* SubscriptionRef.make<HeldFact | null>(
    Option.getOrNull(
      Option.map(stored, (access) => ({
        key: "stored-without-key",
        access,
        serial: 0,
        era: 0,
      })),
    ),
  );
  yield* Effect.addFinalizer(() => PubSub.shutdown(held.pubsub));
  let era = 0;
  const hold = (next: KeyFact) =>
    Effect.andThen(
      SubscriptionRef.update(held, (fact) => {
        if (!Equal.equals(fact?.key, next.key)) era += 1;
        return { ...next, serial: (fact?.serial ?? 0) + 1, era };
      }),
      Effect.ignore(
        storage.save(
          ONLINE_ACCESS_KEY,
          next.access === "key-refused" ? null : next.access,
        ),
      ),
    );
  const markRefused = (key: OpenLibrary["key"]) =>
    Effect.flatMap(SubscriptionRef.get(held), (fact) =>
      fact?.key === "stored-without-key" || Equal.equals(fact?.key, key)
        ? hold({ key: key ?? "stored-without-key", access: "key-refused" })
        : Effect.void,
    );
  let answeredGroups: WebSyncStatus["groupVersions"] = {};

  const request = (
    access: WebApiAccess,
    renew: boolean,
  ): Effect.Effect<KeyFact, OnlineAccessUnread> =>
    Effect.gen(function* () {
      const answer = yield* ports.read(access);
      const refused = answer === "key-refused";
      const renewed = refused && renew ? yield* deps.renewWebApi(access) : null;
      if (renewed) return yield* request(renewed, false);
      const fact = { key: access.apiKey, access: answer };
      const { key } = yield* deps.library;
      yield* hold(fact);
      if (key && !Equal.equals(fact.key, key)) yield* deps.sync;
      return fact;
    });
  const read = Effect.gen(function* () {
    const access = yield* deps.webApi;
    return access && (yield* request(access, true));
  }).pipe(
    Effect.catch((error) =>
      Effect.as(
        Effect.logDebug("The access to the Zotero libraries is unknown").pipe(
          Effect.annotateLogs({ error: error.message }),
        ),
        null,
      ),
    ),
    Effect.withSpan("OnlineAccess.read"),
  );
  const answerOf = (
    library: OpenLibrary,
    fact: HeldFact | null,
  ): AccessAnswer => ({
    access: editAccessOf(library, fact),
    serial: fact?.serial ?? 0,
    era: fact?.era ?? 0,
  });
  const answer = Effect.zipWith(
    deps.library,
    SubscriptionRef.get(held),
    (library, fact) => answerOf(library, fact),
  );
  const answers = Stream.zipLatestWith(
    deps.libraryChanges,
    SubscriptionRef.changes(held),
    (library, fact) => answerOf(library, fact),
  ).pipe(Stream.changes);
  const check = Effect.gen(function* () {
    const fact = yield* read;
    if (fact?.access === "key-refused") yield* deps.sync;
    return fact && (yield* answer);
  });

  const follow = Stream.runForEach(deps.libraryChanges, (open) =>
    Effect.gen(function* () {
      const { status, key } = open;
      if (!key || status.kind !== "running" || status.sync.syncing) return;
      const { problem, groupVersions } = status.sync;
      answeredGroups = Record.filter(
        answeredGroups,
        (version, id) => groupVersions[id] === version,
      );
      const fact = yield* SubscriptionRef.get(held);
      const answered =
        fact && keyProblemOf(fact, open)
          ? problem !== null
          : problem?._tag !== "no-access" &&
            Object.keys(groupVersions).every((id) => id in answeredGroups);
      if (fact && Equal.equals(fact.key, key) && answered) return;
      era += 1;
      if (yield* read) answeredGroups = groupVersions;
    }),
  );

  return {
    current: Effect.map(answer, ({ access }) => access),
    changes: Stream.map(answers, ({ access }) => access).pipe(Stream.changes),
    answers,
    read,
    check,
    follow,
    markRefused,
  };
});
