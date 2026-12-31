import type { WebApiAccess } from "#core/attachment-file/zotero-storage.ts";
import type {
  AccessAnswer,
  AskedLibrary,
  EditAccess,
} from "#core/library-source/access.ts";
import type { Effect, Scope, Stream } from "effect";
import { Context } from "effect";

import type { DeviceStorageError } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import type { UserCancelled } from "@zotlit/plugin-kernel/user-cancel.ts";
import type {
  DbUnavailable,
  ZoteroReadsClient,
} from "@zotlit/zotero-reads/contract/rpc.ts";
import type { WebSyncStatus } from "@zotlit/zotero-reads/contract/web-worker-rpc.ts";

import type { SettledAccess } from "./online-access.ts";
import type { LibrarySourceView } from "./status.ts";
import type {
  OtherDataRefused,
  StoredReplicaFolder,
} from "./stored-replica.ts";

export type LibrarySourceKind = "file" | "web-api";

export type OtherDataScope = "gone-vaults" | "other-folders";

export interface OtherStoredReplicas {
  readonly scope: OtherDataScope;
  readonly folders: readonly StoredReplicaFolder[];
}

export type OtherDataView =
  | { readonly kind: "unread" }
  | ({ readonly kind: "listed" } & OtherStoredReplicas)
  | { readonly kind: "unreadable"; readonly message: string };

export interface ZoteroLanguage {
  readonly setting: string;
  readonly automatic: string;
  readonly effective: string;
}

export class LibrarySource extends Context.Service<
  LibrarySource,
  {
    readonly active: LibrarySourceKind;
    readonly view: Effect.Effect<LibrarySourceView>;
    readonly viewChanges: Stream.Stream<LibrarySourceView>;
    select(kind: LibrarySourceKind): Effect.Effect<void, DeviceStorageError>;
    readonly reload: Effect.Effect<void>;
    readonly keySecret: Effect.Effect<string | null>;
    /**
     * The key that the researcher chose on this device, else the key of the
     * signed-in account. `null` while neither gives a key.
     */
    readonly webApi: Effect.Effect<WebApiAccess | null>;
    /** Another key of the account after Zotero refused `refused`, or `null`. */
    renewWebApi(refused: WebApiAccess): Effect.Effect<WebApiAccess | null>;
    /**
     * What ZotLit may edit in the online library: the last answer of Zotero
     * about the present key. It stays during a sync and with no network. After a
     * start, the stored answer counts for each key of its user until Zotero
     * answers.
     */
    readonly access: Effect.Effect<EditAccess>;
    readonly accessChanges: Stream.Stream<EditAccess>;
    /** The present answer first, then each answer, also an equal one. */
    readonly accessAnswers: Stream.Stream<AccessAnswer>;
    /** Asks Zotero again. `null`: no key, or no answer. */
    readonly checkAccess: Effect.Effect<AccessAnswer | null>;
    /**
     * Asks Zotero after a sync that has another key or another group. Without
     * it, ZotLit asks only on `checkAccess` and `askAccess`.
     */
    readonly followAccess: Effect.Effect<void>;
    /**
     * Opens the page where the researcher gives edit access. Reads the access
     * at each return, and calls `answered` with each new access that Zotero or
     * the library tells. It stops when nothing is left to ask for, or when some
     * access is given that differs. `asked` is the library that needs the
     * access: while it is closed, something is left to ask for.
     */
    askAccess(
      answered: (access: SettledAccess) => Effect.Effect<void>,
      asked?: AskedLibrary | null,
    ): Effect.Effect<void, Error>;
    selectKeySecret(name: string | null): Effect.Effect<void>;
    readonly userReturns: Stream.Stream<unknown>;
    /** Lets this device use the key of the account again after `removeData`. */
    readonly turnOn: Effect.Effect<void, DbUnavailable>;
    /** Opens the account page, and syncs at each return until Zotero is connected. */
    readonly connectZotero: Effect.Effect<void, Error>;
    readonly syncNow: Effect.Effect<void, DbUnavailable | UserCancelled>;
    readonly stopSync: Effect.Effect<void>;
    readonly removeData: Effect.Effect<void, DbUnavailable>;
    replaceData(keyUserID: number): Effect.Effect<void, DbUnavailable>;
    readonly otherData: Effect.Effect<OtherDataView>;
    readonly otherDataChanges: Stream.Stream<OtherDataView>;
    readonly readOtherData: Effect.Effect<void>;
    removeOtherData(
      id: string,
    ): Effect.Effect<void, DbUnavailable | OtherDataRefused>;
    readonly language: Effect.Effect<ZoteroLanguage>;
    readonly syncStatus: Effect.Effect<WebSyncStatus, DbUnavailable>;
    readonly reads: ZoteroReadsClient;
    readonly kinds: readonly LibrarySourceKind[];
  }
>()("zotlit/library-source/LibrarySource") {}

export class ZoteroFileSource extends Context.Service<
  ZoteroFileSource,
  {
    readonly reads: Effect.Effect<ZoteroReadsClient, never, Scope.Scope>;
  }
>()("zotlit/library-source/ZoteroFileSource") {}
