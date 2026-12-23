import type { WebApiAccess } from "#core/attachment-file/zotero-storage.ts";
import type { Redacted, Scope } from "effect";
import {
  Effect,
  Equal,
  Option,
  PubSub,
  Schema,
  Stream,
  SubscriptionRef,
} from "effect";

import type { DeviceStorage } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import type { GroupRoles, KeyDescription } from "@zotlit/zotero-api";

import type { OnlineLibraryStatus } from "./status.ts";
import { accessProblemOf, accountStepOf, deviceKeyRefused } from "./status.ts";

export const ONLINE_ACCESS_KEY = "zotlit-online-library-access";

/**
 * `no-permission`: the researcher did not give ZotLit edit access.
 * `group-read-only`: the group does not let the researcher edit, so more access
 * for ZotLit changes nothing.
 */
export const LibraryAccess = Schema.Literals([
  "edit",
  "no-permission",
  "group-read-only",
]);
export type LibraryAccess = typeof LibraryAccess.Type;

export const OnlineAccess = Schema.Struct({
  userID: Schema.Int,
  /** `null` when ZotLit cannot read the personal library. */
  library: Schema.NullOr(
    Schema.Struct({ access: LibraryAccess, notes: Schema.Boolean }),
  ),
  groups: Schema.Record(Schema.String, LibraryAccess),
});
export type OnlineAccess = typeof OnlineAccess.Type;

/** What ZotLit may edit in the library that is open, for its Zotero user. */
export type EditAccess =
  | { readonly kind: "unknown" }
  | { readonly kind: "known"; readonly access: OnlineAccess }
  /** No key of the researcher opens this library. `problem` tells the next step. */
  | { readonly kind: "blocked"; readonly problem: string };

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
  /** Opens the page of Zotero where the researcher edits their own key. */
  readonly openKeySettings: Effect.Effect<void>;
}

export interface OpenLibrary {
  readonly status: OnlineLibraryStatus;
  readonly key: Redacted.Redacted<string> | null;
  /** The Zotero user whose library this device keeps. */
  readonly userID: number | null;
}

function editAccessOf(
  { status, userID }: OpenLibrary,
  answer: OnlineAccess | null,
): EditAccess {
  const problem = accessProblemOf(status);
  if (problem !== null) return { kind: "blocked", problem };
  return answer !== null && answer.userID === userID
    ? { kind: "known", access: answer }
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
    /** `null` when Zotero gave no answer. */
    readonly read: Effect.Effect<OnlineAccess | "key-refused" | null>;
    /** Reads, and syncs after a refusal, so that the status tells its reason. */
    readonly check: Effect.Effect<OnlineAccess | "key-refused" | null>;
    readonly follow: Effect.Effect<void>;
    readonly forget: Effect.Effect<void>;
  },
  never,
  Scope.Scope
> {
  const { ports, storage } = deps;
  const stored = yield* storage.load(ONLINE_ACCESS_KEY).pipe(
    Effect.map((raw) => storedAccess(raw)),
    Effect.orElseSucceed(() => Option.none<OnlineAccess>()),
  );
  const held = yield* SubscriptionRef.make<OnlineAccess | null>(
    Option.getOrNull(stored),
  );
  yield* Effect.addFinalizer(() => PubSub.shutdown(held.pubsub));
  const hold = (next: OnlineAccess | null) =>
    Effect.andThen(
      SubscriptionRef.set(held, next),
      Effect.ignore(storage.save(ONLINE_ACCESS_KEY, next)),
    );
  let readWith: Redacted.Redacted<string> | null = null;
  const seenGroups = new Set<number>();
  const forget = Effect.suspend(() => {
    readWith = null;
    return Effect.flatMap(SubscriptionRef.get(held), (answer) =>
      answer === null ? Effect.void : hold(null),
    );
  });

  const request = (
    access: WebApiAccess,
    renew: boolean,
  ): Effect.Effect<OnlineAccess | "key-refused", OnlineAccessUnread> =>
    Effect.gen(function* () {
      const answer = yield* ports.read(access);
      const refused = answer === "key-refused";
      const renewed = refused && renew ? yield* deps.renewWebApi(access) : null;
      if (renewed) return yield* request(renewed, false);
      readWith = access.apiKey;
      yield* hold(refused ? null : answer);
      return answer;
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
  const check = Effect.tap(read, (answer) =>
    answer === "key-refused" ? deps.sync : Effect.void,
  );

  const follow = Stream.runForEach(deps.libraryChanges, ({ status, key }) =>
    Effect.gen(function* () {
      if (accountStepOf(status) === "connect" || deviceKeyRefused(status))
        return yield* forget;
      if (!key || status.kind !== "running" || status.sync.syncing) return;
      const groupIDs = status.sync.libraries.flatMap(({ library }) =>
        library.type === "group" ? [library.id] : [],
      );
      const sameKey = Equal.equals(key, readWith);
      if (sameKey && groupIDs.every((id) => seenGroups.has(id))) return;
      if (!sameKey && readWith) yield* forget;
      const answer = yield* check;
      if (answer !== null) for (const id of groupIDs) seenGroups.add(id);
    }),
  );

  return {
    current: Effect.zipWith(
      deps.library,
      SubscriptionRef.get(held),
      (library, answer) => editAccessOf(library, answer),
    ),
    changes: Stream.zipLatestWith(
      deps.libraryChanges,
      SubscriptionRef.changes(held),
      (library, answer) => editAccessOf(library, answer),
    ).pipe(Stream.changes),
    read,
    check,
    follow,
    forget,
  };
});
