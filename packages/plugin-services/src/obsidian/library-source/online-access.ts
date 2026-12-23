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

/** This device starts with it, so that a researcher can edit with no network. */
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

/** How much of what the researcher may edit in Zotero ZotLit may edit too. */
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

export interface OnlineAccessShape {
  /** `null` while it is not known. */
  readonly current: Effect.Effect<OnlineAccess | null>;
  readonly changes: Stream.Stream<OnlineAccess | null>;
  /** Asks Zotero again, for example after it refused a change with a 403. */
  readonly check: Effect.Effect<void>;
  /**
   * Asks Zotero after a sync that has another key or another group. Without it,
   * ZotLit asks only on `check` and `ask`.
   */
  readonly follow: Effect.Effect<void>;
  /**
   * Opens the page where the researcher gives edit access. At each return until
   * more is given, reads the access and calls `answered` with each new answer.
   */
  ask(
    answered: (access: OnlineAccess) => Effect.Effect<void>,
  ): Effect.Effect<void, Error>;
}

export interface SyncedLibrary {
  readonly key: Redacted.Redacted<string>;
  readonly groupIDs: readonly number[];
}

export const makeOnlineAccess = Effect.fnUntraced(function* (deps: {
  readonly ports: OnlineAccessPorts;
  readonly storage: DeviceStorage["Service"];
  readonly userID: number | null;
  readonly webApi: Effect.Effect<WebApiAccess | null>;
  readonly renewWebApi: (
    refused: WebApiAccess,
  ) => Effect.Effect<WebApiAccess | null>;
  readonly synced: Stream.Stream<SyncedLibrary>;
}): Effect.fn.Return<
  Pick<OnlineAccessShape, "current" | "changes" | "follow"> & {
    readonly read: Effect.Effect<OnlineAccess | null>;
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
    Option.getOrNull(
      Option.filter(stored, ({ userID }) => userID === deps.userID),
    ),
  );
  yield* Effect.addFinalizer(() => PubSub.shutdown(held.pubsub));
  const hold = (next: OnlineAccess | null) =>
    Effect.andThen(
      SubscriptionRef.set(held, next),
      Effect.ignore(storage.save(ONLINE_ACCESS_KEY, next)),
    );
  let readWith: Redacted.Redacted<string> | null = null;
  const seenGroups = new Set<number>();

  const request = (
    access: WebApiAccess,
    renew: boolean,
  ): Effect.Effect<OnlineAccess | null, OnlineAccessUnread> =>
    Effect.gen(function* () {
      const answer = yield* ports.read(access);
      if (answer !== "key-refused") {
        readWith = access.apiKey;
        yield* hold(answer);
        return answer;
      }
      const renewed = renew ? yield* deps.renewWebApi(access) : null;
      return renewed && (yield* request(renewed, false));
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

  const follow = Stream.runForEach(deps.synced, ({ key, groupIDs }) =>
    Effect.suspend(() => {
      if (
        Equal.equals(key, readWith) &&
        groupIDs.every((id) => seenGroups.has(id))
      )
        return Effect.void;
      return Effect.map(read, (answer) => {
        if (answer) for (const id of groupIDs) seenGroups.add(id);
      });
    }),
  );

  return {
    current: SubscriptionRef.get(held),
    changes: SubscriptionRef.changes(held),
    read,
    follow,
    forget: Effect.flatMap(
      Effect.orElseSucceed(storage.load(ONLINE_ACCESS_KEY), () => null),
      (saved) => (saved === null ? Effect.void : hold(null)),
    ),
  };
});
