import type { CliData } from "obsidian";

import { Context, Effect, Layer, Stream } from "effect";
import type { Scope } from "effect";

import type { NodeDatabaseClient } from "@zotlit/db/client/node";
import { fakeCliHost } from "@zotlit/obsidian-kit/__fixtures__/cli-host.ts";
import { cliInput } from "@zotlit/obsidian-kit/worker/cli-input.ts";
import {
  inProcessClient,
  sharedClientOpener,
} from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import { layerZoteroReads, ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import { Connection, layerRcRef } from "@zotlit/zotero-reads/worker/connection.ts";
import type { ItemSearch } from "@zotlit/zotero-reads/worker/item-search.ts";
import { layerFullTextItemSearch } from "@zotlit/zotero-reads/worker/item-search.ts";

import { layerTestQueryService } from "#__fixtures__/item-query.ts";
import { registerQueryCli } from "#desktop/item-query/cli.ts";
import { QueryService } from "#obsidian/item-query/service.ts";
import { QUERY_COMMAND } from "#worker/item-query/contract.ts";
import { makeQueryJobRunner } from "#worker/item-query/job.ts";

type ItemIndexState = Effect.Success<
  NonNullable<Connection["Service"]["searchIndex"]>["state"]
>;

export interface SearchCliOptions {
  readonly itemSearch?: Layer.Layer<ItemSearch, never, Connection>;
  /** The state that the connection gives for the index of the item records, in place of its own. */
  readonly itemIndex?: ItemIndexState;
}

export type SearchCli = (params: CliData) => Effect.Effect<string, Error>;

/** zotlit:query as a person calls it: the registered handler, the decode and the delivery of the renderer, and the job of the Worker on the database and its search indexes. */
export const searchCli = Effect.fnUntraced(function* (
  db: NodeDatabaseClient,
  { itemSearch, itemIndex }: SearchCliOptions = {},
): Effect.fn.Return<SearchCli, never, Scope.Scope> {
  const shared = layerRcRef(sharedClientOpener(db));
  const connection =
    itemIndex === undefined
      ? shared
      : Layer.effect(Connection)(
          Effect.map(Connection, (opened) =>
            Connection.of({
              ...opened,
              searchIndex: { state: Effect.succeed(itemIndex), changes: Stream.empty },
            }),
          ),
        ).pipe(Layer.provide(shared));
  const client = inProcessClient(connection, {
    queryJobs: makeQueryJobRunner({ meter: {} }),
    itemSearch: itemSearch ?? layerFullTextItemSearch({ slipTerms: 8 }),
  });
  const readsContext = yield* Layer.build(layerZoteroReads(client));
  const { reads } = Context.get(readsContext, ZoteroReads);
  const serviceContext = yield* Layer.build(
    layerTestQueryService({
      reads,
      source: {
        sourceId: "search-source",
        databasePath: "/zotero/zotero.sqlite",
        dataDir: "/zotero",
        baseAttachmentPath: null,
      },
      vaultName: "Research",
      basePath: "/vaults/research",
    }),
  );
  const service = Context.get(serviceContext, QueryService);
  const { host, command } = fakeCliHost();
  registerQueryCli(host, service);
  const { handler } = command(QUERY_COMMAND);
  return (params) => handler(cliInput(params));
});
