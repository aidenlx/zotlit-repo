import { DurableObject } from "cloudflare:workers";
import {
  Cause,
  Context,
  Effect,
  Exit,
  Layer,
  Redacted,
  Result,
  Schema,
  SchemaIssue,
  Scope,
} from "effect";
import { FetchHttpClient } from "effect/http";

import { RELEASE_REPOSITORY } from "@zotlit/config/repositories";
import { loadSqliteWasm } from "@zotlit/drizzle-sqlite-wasm";
import { sqliteWasmTrampolines } from "@zotlit/drizzle-sqlite-wasm/trampolines";
import { heldRowStore, openPageStore } from "@zotlit/page-store";
import type { HeldRowStore, PageStore, RowStore } from "@zotlit/page-store";
import { durableObjectRowStore } from "@zotlit/page-store/durable-object";
import {
  QUERY_COMMAND,
  QUERY_SCHEMA_COMMAND,
  QUERY_VALUES_COMMAND,
} from "@zotlit/query-views/worker/item-query/contract.ts";
import type { QueryCliCommand } from "@zotlit/query-views/worker/item-query/contract.ts";
import engineModule from "@zotlit/search-tokenizer/libraries/sqlite-engine.wasm";
import { MAX_OBJECTS_PER_REQUEST } from "@zotlit/web-library";
import type { WebSyncStatus } from "@zotlit/zotero-reads/contract/web-worker-rpc.ts";
import { Connection } from "@zotlit/zotero-reads/worker/connection.ts";
import { wasmReplicaDriver } from "@zotlit/zotero-reads/worker/replica-driver-wasm.ts";
import type { ReplicaDriver } from "@zotlit/zotero-reads/worker/replica-driver.ts";
import {
  layerWebApiSource,
  WebLibrarySync,
} from "@zotlit/zotero-reads/worker/web-api-source.ts";

import type { AnswerSource } from "./answer.ts";
import { answerCli, noCopyAnswer } from "./answer.ts";
import { BUILD } from "./build.ts";
import type {
  CliAnswer,
  CliArguments,
  Copy,
  InvalidSyncRequest,
  NoCopyStatus,
  ReplicaMethods,
  ReplicaStatus,
  SourceOffer,
} from "./interface.ts";
import { SYNC_REQUEST_RULES, SyncRequest } from "./interface.ts";
import {
  BUDGET_BYTES,
  CACHE_BYTES,
  FIRST_SYNC_CACHE_BYTES,
  HELD_LIMIT_BYTES,
} from "./limits.ts";

const SYNC_REQUEST_SHAPE =
  "The sync request must be an object with the fields userID and apiKey.";

const decodeSyncRequest = Schema.decodeUnknownResult(SyncRequest);
const syncRequestIssues = SchemaIssue.makeFormatterStandardSchemaV1();

function invalidSyncRequest(issue: SchemaIssue.Issue): InvalidSyncRequest {
  const field = syncRequestIssues(issue).issues[0]?.path?.[0];
  return {
    state: "invalid-request",
    reason:
      field === "userID" || field === "apiKey"
        ? SYNC_REQUEST_RULES[field]
        : SYNC_REQUEST_SHAPE,
  };
}

const holdsNoCopy = (status: ReplicaStatus): status is NoCopyStatus =>
  status.state === "never-synced" || status.copy === null;

const STOPPED =
  "The sync stopped before it finished. Call sync again: it continues from the last write.";

type Outcome = Extract<
  ReplicaStatus,
  { state: "ready" | "refused" | "failed" }
>;

interface Saved {
  readonly outcome: Outcome | null;
  readonly started: boolean;
}

interface Copier {
  readonly held: HeldRowStore;
  readonly pages: PageStore;
  readonly sharedDriver: ReplicaDriver;
  readonly close: () => void;
}

interface Source {
  readonly copier: Copier;
  readonly scope: Scope.Closeable;
  readonly connection: Connection["Service"];
  readonly sync: WebLibrarySync["Service"];
  readers: number;
  idle: PromiseWithResolvers<void> | undefined;
}

const STATE_TABLE =
  "create table if not exists replica_state (id integer primary key check (id = 1), outcome text, started integer not null)";

function copyOf(status: WebSyncStatus, syncedAt: string): Copy {
  return {
    syncedAt,
    libraries: status.libraries.flatMap(({ library, committedVersion }) =>
      committedVersion === null
        ? []
        : [
            {
              library: { type: library.type, id: library.id },
              version: committedVersion,
            },
          ],
    ),
  };
}

function outcomeOf(
  exit: Exit.Exit<void, unknown>,
  status: WebSyncStatus,
  before: Copy | null,
): Outcome {
  const { problem } = status;
  if (Exit.isSuccess(exit) && problem === null)
    return {
      state: "ready",
      copy: copyOf(status, Temporal.Now.instant().toString()),
    };
  if (
    problem?._tag === "key-invalid" ||
    problem?._tag === "no-access" ||
    problem?._tag === "account-changed"
  )
    return { state: "refused", reason: problem.message, copy: before };
  return {
    state: "failed",
    reason: problem?.message ?? reasonOf(exit),
    copy: before,
  };
}

function reasonOf(exit: Exit.Exit<void, unknown>): string {
  return Exit.isFailure(exit) ? messageOf(exit.cause) : STOPPED;
}

function messageOf(cause: Cause.Cause<unknown>): string {
  const error = Cause.squash(cause);
  return Error.isError(error) ? error.message : String(error);
}

function abortOnFailedWrite(rows: RowStore, abort: () => never): RowStore {
  return {
    ...rows,
    transaction: (body) => {
      try {
        return rows.transaction(body);
      } catch {
        return abort();
      }
    },
  };
}

export interface ReplicaEnv {
  /** The address of the Zotero Web API. Without it, `https://api.zotero.org`. */
  readonly ZOTERO_API_BASE_URL?: string;
}

export class Replica
  extends DurableObject<ReplicaEnv>
  implements ReplicaMethods
{
  #copier: Promise<Copier> | undefined;
  #source: Promise<Source> | undefined;
  #syncSource: Source | undefined;
  #pending: SyncRequest | undefined;
  #syncing: Promise<void> | undefined;
  #erasures = 0;

  protected rowStore(): RowStore {
    return abortOnFailedWrite(durableObjectRowStore(this.ctx.storage), () =>
      this.ctx.abort(
        "A write of the copy failed: the object starts again from its last write",
      ),
    );
  }

  async sync(input: unknown): Promise<ReplicaStatus | InvalidSyncRequest> {
    const request = decodeSyncRequest(input);
    if (Result.isFailure(request))
      return invalidSyncRequest(request.failure.issue);
    if (this.#syncing === undefined && this.#pending === undefined) {
      this.#pending = request.success;
      this.#save({ ...this.#saved(), started: true });
      await this.ctx.storage.setAlarm(Temporal.Now.instant().epochMilliseconds);
    }
    return this.status();
  }

  async alarm(): Promise<void> {
    const request = this.#pending;
    this.#pending = undefined;
    if (request === undefined) {
      const saved = this.#saved();
      if (saved.started)
        this.#save({ outcome: this.#stopped(saved), started: false });
      return;
    }
    const erasures = this.#erasures;
    const syncing = this.#runSync(request).then((outcome) => {
      if (erasures === this.#erasures) this.#save({ outcome, started: false });
    });
    this.#syncing = syncing;
    try {
      await syncing;
    } finally {
      this.#syncing = undefined;
    }
  }

  async status(): Promise<ReplicaStatus> {
    const saved = this.#saved();
    const copy = saved.outcome?.copy ?? null;
    if (this.#syncing !== undefined || this.#pending !== undefined) {
      const source = this.#syncSource;
      const progress = source
        ? (await Effect.runPromise(source.sync.status)).progress
        : null;
      return { state: "syncing", progress, copy };
    }
    if (saved.started) return this.#stopped(saved);
    return saved.outcome ?? { state: "never-synced" };
  }

  query(args: CliArguments): Promise<CliAnswer> {
    return this.#read(QUERY_COMMAND, (source) => answerCli.query(args, source));
  }

  values(args: CliArguments): Promise<CliAnswer> {
    return this.#read(QUERY_VALUES_COMMAND, (source) =>
      answerCli.values(args, source),
    );
  }

  schema(args: CliArguments): Promise<CliAnswer> {
    return this.#read(QUERY_SCHEMA_COMMAND, (source) =>
      answerCli.schema(args, source),
    );
  }

  guide(args: CliArguments): Promise<CliAnswer> {
    return Effect.runPromise(answerCli.guide(args));
  }

  async erase(): Promise<void> {
    this.#forgetCopy();
    const current = this.#source;
    this.#source = undefined;
    if (current !== undefined) await this.#close(await current);
    await this.#syncing;
    const copier = this.#copier;
    this.#copier = undefined;
    (await copier)?.close();
    await this.ctx.storage.deleteAll();
  }

  async source(): Promise<SourceOffer> {
    return {
      repository: `https://github.com/${RELEASE_REPOSITORY}`,
      commit: BUILD.commit,
    };
  }

  #saved(): Saved {
    this.ctx.storage.sql.exec(STATE_TABLE);
    const [row] = this.ctx.storage.sql
      .exec("select outcome, started from replica_state")
      .toArray();
    const outcome = row?.outcome;
    return {
      outcome:
        typeof outcome === "string" && outcome !== ""
          ? (JSON.parse(outcome) as Outcome)
          : null,
      started: Number(row?.started ?? 0) === 1,
    };
  }

  #save({ outcome, started }: Saved): void {
    this.ctx.storage.sql.exec(
      "insert into replica_state (id, outcome, started) values (1, ?, ?) on conflict (id) do update set outcome = excluded.outcome, started = excluded.started",
      outcome === null ? "" : JSON.stringify(outcome),
      started ? 1 : 0,
    );
  }

  #forgetCopy(): void {
    this.#erasures++;
    this.#pending = undefined;
    this.#save({ outcome: null, started: false });
  }

  #stopped({ outcome }: Saved): Outcome {
    return { state: "failed", reason: STOPPED, copy: outcome?.copy ?? null };
  }

  #copy(): Promise<Copier> {
    this.#copier ??= (async () => {
      const held = heldRowStore(this.rowStore(), {
        limitBytes: HELD_LIMIT_BYTES,
      });
      const pages = openPageStore(held, { cacheBytes: CACHE_BYTES });
      const engine = await loadSqliteWasm({
        wasm: engineModule,
        storage: "custom",
        install: pages.install,
        trampolines: sqliteWasmTrampolines,
      });
      const driver = wasmReplicaDriver(engine, {
        tokenizerVersion: BUILD.tokenizerVersion,
      });
      return {
        held,
        pages,
        sharedDriver: { ...driver, close: () => undefined },
        close: driver.close,
      };
    })();
    return this.#copier;
  }

  #openReader(): Promise<Source> {
    return this.#openSource(undefined);
  }

  #openSync(request: SyncRequest): Promise<Source> {
    return this.#openSource(request);
  }

  async #openSource(sync: SyncRequest | undefined): Promise<Source> {
    const copier = await this.#copy();
    const scope = Scope.makeUnsafe();
    const layer = layerWebApiSource({
      driver: Effect.succeed(copier.sharedDriver),
      initial: {
        source: "web-api",
        apiKey: Redacted.make(sync?.apiKey ?? ""),
        poolDirectory: "/replica",
        ...(this.env.ZOTERO_API_BASE_URL !== undefined && {
          baseUrl: this.env.ZOTERO_API_BASE_URL,
        }),
        ...(sync && { consentedUserID: sync.userID }),
        logLevel: null,
      },
      objectsPerRequest: MAX_OBJECTS_PER_REQUEST,
      budgetBytes: BUDGET_BYTES,
      syncOnOpen: false,
    }).pipe(Layer.provide(FetchHttpClient.layer));
    const built = await Effect.runPromise(Layer.buildWithScope(layer, scope));
    return {
      copier,
      scope,
      connection: Context.get(built, Connection),
      sync: Context.get(built, WebLibrarySync),
      readers: 0,
      idle: undefined,
    };
  }

  #replaceSource(next: () => Promise<Source>): Promise<Source> {
    const previous = this.#source;
    const opening = (async () => {
      if (previous !== undefined) await this.#close(await previous);
      return next();
    })();
    this.#source = opening;
    return opening;
  }

  async #close(source: Source): Promise<void> {
    while (source.readers > 0) {
      source.idle = Promise.withResolvers();
      await source.idle.promise;
    }
    await Effect.runPromise(Scope.close(source.scope, Exit.void));
  }

  async #read(
    command: QueryCliCommand,
    answer: (source: AnswerSource) => Effect.Effect<CliAnswer>,
  ): Promise<CliAnswer> {
    const erasures = this.#erasures;
    const status = await this.status();
    if (holdsNoCopy(status)) return noCopyAnswer(command, status);
    if (erasures !== this.#erasures) return this.#read(command, answer);
    this.#source ??= this.#openReader();
    const source = await this.#source;
    source.readers++;
    try {
      return await Effect.runPromise(
        answer({
          connection: source.connection,
          budgetBytes: BUDGET_BYTES,
          pluginVersion: BUILD.pluginVersion,
        }),
      );
    } finally {
      source.readers--;
      if (source.readers === 0) source.idle?.resolve();
    }
  }

  async #runSync(request: SyncRequest): Promise<Outcome> {
    const before = this.#saved().outcome?.copy ?? null;
    const opening = this.#replaceSource(() => this.#openSync(request));
    const source = await opening;
    this.#syncSource = source;
    if (before === null)
      source.copier.pages.setCacheBytes(FIRST_SYNC_CACHE_BYTES);
    try {
      const exit = await Effect.runPromiseExit(source.connection.refresh);
      const status = await Effect.runPromise(source.sync.status);
      source.copier.held.flush();
      return outcomeOf(exit, status, before);
    } finally {
      source.copier.pages.setCacheBytes(CACHE_BYTES);
      this.#syncSource = undefined;
      if (this.#source === opening) this.#source = undefined;
      await this.#close(source);
    }
  }
}
