import type { QueryJobRunner } from "#worker/handlers.ts";
import { it } from "@effect/vitest";
import { Effect } from "effect";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect } from "vitest";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { layerWebApiFetch } from "@zotlit/web-library/fake-zotero-api";

import { serveZoteroReadsReplica } from "./serve-replica.ts";

import { SEED } from "#__fixtures__/reads-seed.ts";
import { seededApi, webApiConfig } from "#__fixtures__/web-api.ts";
import { workerChannel } from "#__fixtures__/worker-channel.ts";
import { startReplicaWorker } from "#client/web-worker.ts";

const root = mkdtempSync(join(tmpdir(), "zotlit-replica-root-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const startReads = (
  api: ReturnType<typeof seededApi>,
  replicaFolder: string,
  budgetBytes?: number,
) =>
  Effect.gen(function* () {
    const channel = yield* workerChannel;
    serveZoteroReadsReplica(channel.scope, {
      httpClient: layerWebApiFetch(api.fetch),
      queryJobs: stubService<QueryJobRunner>("QueryJobRunner", {}),
    });
    return yield* startReplicaWorker("/* worker */", {
      config: webApiConfig(api.key),
      replicaFolder,
      searchTokenizer: null,
      spawn: channel.spawn,
      budgetBytes,
    });
  });

describe("the desktop Worker root of the online library", () => {
  it.effect(
    "keeps the replica in a SQLite file in the folder of its initial message and reads the libraries of the account from it",
    () =>
      Effect.gen(function* () {
        const api = seededApi(SEED, { userID: 42, username: "reader" });
        const folder = join(root, "zotlit", "vault-id");
        const reads = yield* startReads(api, folder);
        yield* reads.Refresh();
        const libraries = yield* reads.Libraries({});
        expect(
          libraries.map(({ type, groupID, name }) => ({ type, groupID, name })),
        ).toEqual([
          { type: "user", groupID: null, name: null },
          { type: "group", groupID: 900, name: "Lab" },
        ]);
        expect(existsSync(join(folder, "zotero-replica.sqlite"))).toBe(true);
      }).pipe(Effect.scoped),
    30_000,
  );

  it.effect(
    "asks for 100 items in one request, as the Zotero desktop client does, with a budget of 64 MiB",
    () =>
      Effect.gen(function* () {
        const api = seededApi(SEED, { userID: 42, username: "reader" });
        for (let index = 0; index < 150; index++)
          api.api.user.putItem({
            key: `MANY${String(index).padStart(4, "0")}`,
            itemType: "journalArticle",
          });
        const reads = yield* startReads(
          api,
          join(root, "zotlit", "wide-vault"),
          64 * 1024 ** 2,
        );
        yield* reads.Refresh();
        const widths = api.api.requests
          .filter((request) => request.query.itemKey !== undefined)
          .map((request) => request.query.itemKey!.split(",").length);
        expect(Math.max(...widths)).toBe(100);
      }).pipe(Effect.scoped),
    30_000,
  );
});
