/** The arguments of a ZotLit Query CLI command, flag name to value, as `obsidian zotlit:query` takes them (ADR 0071). */
export type CliArguments = Readonly<Record<string, string>>;

/** One ZotLit Query CLI answer: the JSON envelope text, byte-equal to the text that the CLI prints. */
export type CliAnswer = string;

export interface SyncRequest {
  /** The Zotero user ID that the key belongs to. A key of another user ends the sync as refused. */
  readonly userID: number;
  /** The Zotero API key. The object keeps it in memory for one sync and never stores it. */
  readonly apiKey: string;
}

export type SyncProgress =
  | {
      readonly phase: "download";
      readonly done: number;
      readonly total: number | null;
    }
  | { readonly phase: "apply"; readonly done: number; readonly total: number }
  | { readonly phase: "waiting" };

export interface LibraryCopy {
  readonly library: { readonly type: "user" | "group"; readonly id: number };
  readonly version: number;
}

/** The copy that queries read: the library versions of the last sync that committed, and its end time (ISO 8601). */
export interface Copy {
  readonly libraries: readonly LibraryCopy[];
  readonly syncedAt: string;
}

export type ReplicaStatus =
  | { readonly state: "never-synced" }
  | {
      readonly state: "syncing";
      readonly progress: SyncProgress | null;
      readonly copy: Copy | null;
    }
  | { readonly state: "ready"; readonly copy: Copy }
  /** The key does not work for this account: Zotero refused it, it can read no library, or it belongs to another Zotero user. */
  | {
      readonly state: "refused";
      readonly reason: string;
      readonly copy: Copy | null;
    }
  | {
      readonly state: "failed";
      readonly reason: string;
      readonly copy: Copy | null;
    };

export interface SourceOffer {
  /** The address of the source repository of this Worker script (AGPL-3.0). */
  readonly repository: string;
  /** The commit that this build was made from. */
  readonly commit: string;
}

export interface ReplicaMethods {
  /** Starts a sync in the alarm of the object, or joins the sync that runs, and answers the state at once. */
  sync(request: SyncRequest): Promise<ReplicaStatus>;
  status(): Promise<ReplicaStatus>;
  /** `zotlit:query` on the copy. A query starts no sync. */
  query(args: CliArguments): Promise<CliAnswer>;
  /** `zotlit:query-values` on the copy. */
  values(args: CliArguments): Promise<CliAnswer>;
  /** `zotlit:query-schema`. */
  schema(args: CliArguments): Promise<CliAnswer>;
  /** `zotlit:query-guide`. */
  guide(args: CliArguments): Promise<CliAnswer>;
  /** Removes the copy and each row of the object. */
  erase(): Promise<void>;
  source(): Promise<SourceOffer>;
}
