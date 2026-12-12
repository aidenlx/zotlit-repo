import * as BrowserWorkerRunner from "@effect/platform-browser/BrowserWorkerRunner";
import { Effect, Layer } from "effect";
import { RpcServer } from "effect/rpc";

import type {
  CitekeyStore,
  StoredRecord,
} from "@zotlit/citations/worker/citation-index/store.ts";
import { layerParseHandlers } from "@zotlit/citations/worker/citation-parse/handlers.ts";
import { CitationParseRpc } from "@zotlit/citations/worker/citation-parse/rpc.ts";

// The production parse Worker root with the store in memory: Node has no IndexedDB.
const records = new Map<string, StoredRecord>();
const memoryStore: CitekeyStore = {
  load: () =>
    Promise.resolve([...records.values()].map((record) => structuredClone(record))),
  get: (path) => Promise.resolve(structuredClone(records.get(path))),
  getMany: (paths) =>
    Promise.resolve(
      paths.flatMap((path) => {
        const record = records.get(path);
        return record ? [structuredClone(record)] : [];
      }),
    ),
  put: (record) => {
    records.set(record.path, structuredClone(record));
    return Promise.resolve();
  },
  drop: (path) => {
    records.delete(path);
    return Promise.resolve();
  },
  clear: () => {
    records.clear();
    return Promise.resolve();
  },
  close: () => {},
};

RpcServer.layer(CitationParseRpc, { disableTracing: true }).pipe(
  Layer.provide(layerParseHandlers(() => Promise.resolve(memoryStore))),
  Layer.provide(
    RpcServer.layerProtocolWorkerRunner.pipe(
      Layer.provide(BrowserWorkerRunner.layer),
    ),
  ),
  Layer.launch,
  Effect.runFork,
);
