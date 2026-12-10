import { Duration, Effect, Schema } from "effect";
import { HttpClient, HttpClientError } from "effect/http";

import type { CslItemData } from "@zotlit/db";
import { withLogCategory } from "@zotlit/plugin-kernel/worker/effect-log-category.ts";
import { ZoteroHttp } from "@zotlit/plugin-kernel/zotero-http.ts";
import { ZOTERO_HTTP_PORT_PREF } from "@zotlit/plugin-services/desktop/zotero-pref/prefs-file.ts";
import {
  BETTER_CSL_JSON,
  localOrigin,
  makeClient,
  ZoteroLocalApi,
} from "@zotlit/zotero-api";
import { formatIndexedKey } from "@zotlit/zotero-types/keys";

export const LOCAL_API_PREF = "httpServer.localAPI.enabled";

const ZOTERO_ANSWER_TIMEOUT = Duration.seconds(30);

export type BibliographySource = "better-bibtex" | "local-api";

export interface BibliographyItemRef {
  itemKey: string;
  libraryID: number;
  groupID: number | null;
}

export interface BibliographyPorts {
  httpPort: number | null;
  localApiEnabled: boolean;
  localLibraryIDs?: boolean;
}

export type BibliographyFailure =
  | { code: "zotero-port-automatic"; pref: string }
  | { code: "zotero-unreachable"; port: number }
  | { code: "zotero-timeout"; seconds: number }
  | { code: "local-api-disabled"; pref: string }
  | { code: "source-failed"; source: BibliographySource; detail: string }
  | { code: "items-missing"; source: BibliographySource; indexedKeys: string[] }
  | { code: "citation-key-missing"; indexedKeys: string[] };

export type BibliographyResult =
  | {
      source: BibliographySource | null;
      items: ReadonlyMap<string, CslItemData>;
    }
  | { error: BibliographyFailure };

export const fetchBibliography = Effect.fn("Bibliography.fetchBibliography")(
  function* (
    refs: readonly BibliographyItemRef[],
    ports: BibliographyPorts,
  ): Effect.fn.Return<BibliographyResult, never, ZoteroHttp> {
    if (refs.length === 0) return { source: null, items: new Map() };
    if (ports.httpPort === null) {
      return {
        error: { code: "zotero-port-automatic", pref: ZOTERO_HTTP_PORT_PREF },
      };
    }

    const zotero = {
      port: ports.httpPort,
      client: yield* clientAt(ports.httpPort),
    };
    if (ports.localLibraryIDs === false) {
      yield* Effect.logDebug(
        "The online library is the source; the bibliography comes from the local API by key",
      );
      return yield* fromLocalApi(refs, zotero, ports.localApiEnabled);
    }

    const probe = yield* ask(
      zotero.port,
      zotero.client.betterBibtex.ready({
        payload: { jsonrpc: "2.0", method: "api.ready", params: [], id: 1 },
      }),
    );
    if ("failure" in probe) return { error: probe.failure };
    if ("answer" in probe && "result" in probe.answer) {
      return yield* fromBetterBibtex(refs, zotero);
    }
    yield* Effect.logDebug(
      "Better BibTeX did not answer; falling back to the local API",
    );
    return yield* fromLocalApi(refs, zotero, ports.localApiEnabled);
  },
  withLogCategory("pandoc", "bibliography"),
);

const clientAt = Effect.fnUntraced(function* (port: number) {
  const http = yield* ZoteroHttp;
  return yield* makeClient(ZoteroLocalApi, { baseUrl: localOrigin(port) }).pipe(
    Effect.provideService(HttpClient.HttpClient, http),
  );
});

interface Zotero {
  readonly port: number;
  readonly client: Effect.Success<ReturnType<typeof clientAt>>;
}

const fromBetterBibtex = Effect.fn("Bibliography.fromBetterBibtex")(
  function* (
    refs: readonly BibliographyItemRef[],
    zotero: Zotero,
  ): Effect.fn.Return<BibliographyResult> {
    const lookup = yield* ask(
      zotero.port,
      zotero.client.betterBibtex.citationKey({
        payload: {
          jsonrpc: "2.0",
          method: "item.citationkey",
          params: [refs.map(rpcItemKey)],
          id: 1,
        },
      }),
    ).pipe(Effect.map((asked) => rpcResult(asked)));
    if ("error" in lookup) return lookup;

    const cited: { ref: BibliographyItemRef; citationKey: string }[] = [];
    const keyless: string[] = [];
    for (const ref of refs) {
      const citationKey = lookup.result[rpcItemKey(ref)];
      if (citationKey) {
        cited.push({ ref, citationKey });
      } else {
        keyless.push(indexedKeyOf(ref));
      }
    }
    if (keyless.length > 0) {
      return { error: { code: "citation-key-missing", indexedKeys: keyless } };
    }

    const entries = new Map<string, CslItemData>();
    for (const [libraryID, group] of groupBy(cited, (c) => c.ref.libraryID)) {
      const exported = yield* ask(
        zotero.port,
        zotero.client.betterBibtex.export({
          payload: {
            jsonrpc: "2.0",
            method: "item.export",
            params: [
              group.map((c) => c.citationKey),
              BETTER_CSL_JSON,
              libraryID,
            ],
            id: 1,
          },
        }),
      ).pipe(Effect.map((asked) => rpcResult(asked)));
      if ("error" in exported) return exported;
      for (const item of exported.result) {
        entries.set(citationAddress(libraryID, item.id), item);
      }
    }

    return join(
      "better-bibtex",
      cited.map((c) => [
        indexedKeyOf(c.ref),
        entries.get(citationAddress(c.ref.libraryID, c.citationKey)),
      ]),
    );
  },
  withLogCategory("pandoc", "bibliography"),
);

const fromLocalApi = Effect.fn("Bibliography.fromLocalApi")(
  function* (
    refs: readonly BibliographyItemRef[],
    zotero: Zotero,
    localApiEnabled: boolean,
  ): Effect.fn.Return<BibliographyResult> {
    if (!localApiEnabled) return { error: localApiDisabled() };

    const entries = new Map<string, CslItemData>();
    for (const [groupID, group] of groupBy(refs, (ref) => ref.groupID)) {
      const read = yield* ask(
        zotero.port,
        zotero.client.localRead.cslItems({
          params:
            groupID === null
              ? { libraryType: "users", libraryID: 0 }
              : { libraryType: "groups", libraryID: groupID },
          query: {
            itemKey: group.map((ref) => ref.itemKey).join(","),
            include: "csljson",
          },
        }),
      );
      if ("failure" in read) return { error: read.failure };
      if ("refused" in read) return { error: yield* refusal(read.refused) };
      for (const entry of read.answer) {
        const [item] = entry.csljson;
        if (item) entries.set(formatIndexedKey(entry.key, groupID), item);
      }
    }

    return join(
      "local-api",
      refs.map((ref) => [indexedKeyOf(ref), entries.get(indexedKeyOf(ref))]),
    );
  },
  withLogCategory("pandoc", "bibliography"),
);

function join(
  source: BibliographySource,
  resolved: readonly (readonly [
    indexedKey: string,
    item: CslItemData | undefined,
  ])[],
): BibliographyResult {
  const items = new Map<string, CslItemData>();
  const missing: string[] = [];
  for (const [indexedKey, item] of resolved) {
    if (item) items.set(indexedKey, item);
    else missing.push(indexedKey);
  }
  return missing.length > 0
    ? { error: { code: "items-missing", source, indexedKeys: missing } }
    : { source, items };
}

type Asked<A, E> =
  | { readonly answer: A }
  | { readonly failure: BibliographyFailure }
  | { readonly refused: E };

function ask<A, E>(
  port: number,
  request: Effect.Effect<A, E>,
): Effect.Effect<Asked<A, E>> {
  return request.pipe(
    Effect.map((answer): Asked<A, E> => ({ answer })),
    Effect.catch((error) =>
      HttpClientError.isHttpClientError(error) &&
      error.reason._tag === "TransportError"
        ? Effect.logDebug("Zotero's HTTP server did not answer").pipe(
            Effect.annotateLogs({ port, error: error.message }),
            Effect.as<Asked<A, E>>({ failure: zoteroUnreachable(port) }),
          )
        : Effect.succeed<Asked<A, E>>({ refused: error }),
    ),
    Effect.timeoutOrElse({
      duration: ZOTERO_ANSWER_TIMEOUT,
      orElse: () =>
        Effect.logDebug("Zotero gave no answer in time").pipe(
          Effect.annotateLogs({ port }),
          Effect.as<Asked<A, E>>({ failure: zoteroTimeout() }),
        ),
    }),
  );
}

type RpcAnswer<A> =
  | { readonly result: A }
  | { readonly error: { readonly message: string } };

function rpcResult<A>(
  asked: Asked<RpcAnswer<A>, unknown>,
): { result: A } | { error: BibliographyFailure } {
  if ("failure" in asked) return { error: asked.failure };
  if ("refused" in asked) {
    return {
      error: betterBibtexFailed(
        "Better BibTeX stopped answering its JSON-RPC endpoint",
      ),
    };
  }
  return "error" in asked.answer
    ? { error: betterBibtexFailed(asked.answer.error.message) }
    : { result: asked.answer.result };
}

const REFUSAL_STATUS = {
  BadRequest: 400,
  PreconditionFailed: 412,
  NotImplemented: 501,
} as const;

type CslItemsError = Effect.Error<
  ReturnType<Zotero["client"]["localRead"]["cslItems"]>
>;

const refusal = Effect.fnUntraced(function* (
  error: CslItemsError,
): Effect.fn.Return<BibliographyFailure> {
  if (Schema.isSchemaError(error)) return localApiFailed(error.message);
  if (HttpClientError.isHttpClientError(error)) {
    if (!("response" in error.reason)) return localApiFailed(error.message);
    const { response } = error.reason;
    const text = yield* response.text.pipe(Effect.orElseSucceed(() => ""));
    return localApiFailed(`${response.status} ${text.trim()}`);
  }
  if (error._tag === "Forbidden") return localApiDisabled();
  return localApiFailed(`${REFUSAL_STATUS[error._tag]} ${error.text.trim()}`);
});

function betterBibtexFailed(detail: string): BibliographyFailure {
  return { code: "source-failed", source: "better-bibtex", detail };
}

function localApiFailed(detail: string): BibliographyFailure {
  return { code: "source-failed", source: "local-api", detail };
}

function zoteroUnreachable(port: number): BibliographyFailure {
  return { code: "zotero-unreachable", port };
}

function zoteroTimeout(): BibliographyFailure {
  return {
    code: "zotero-timeout",
    seconds: Duration.toSeconds(ZOTERO_ANSWER_TIMEOUT),
  };
}

function localApiDisabled(): BibliographyFailure {
  return { code: "local-api-disabled", pref: LOCAL_API_PREF };
}

function rpcItemKey(ref: BibliographyItemRef): string {
  return `${ref.libraryID}:${ref.itemKey}`;
}

function citationAddress(libraryID: number, citationKey: string): string {
  return `${libraryID}:${citationKey}`;
}

function indexedKeyOf(ref: BibliographyItemRef): string {
  return formatIndexedKey(ref.itemKey, ref.groupID);
}

function groupBy<T, K>(items: readonly T[], key: (item: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const item of items) {
    const group = groups.get(key(item));
    if (group) group.push(item);
    else groups.set(key(item), [item]);
  }
  return groups;
}
