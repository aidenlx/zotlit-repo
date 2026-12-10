import { fillMissing } from "@zotlit/plugin-kernel/worker/fills.ts";
import { ZOTLIT_FLOOR } from "@zotlit/plugin-kernel/worker/zotlit-floor.ts";
import type { QueryMeter } from "@zotlit/query-views/worker/item-query/trace.ts";
import type { FLOOR_PIECE_URL_GLOBAL } from "@zotlit/zotero-reads/contract/web-worker.ts";

const webQueryMeter: QueryMeter = {};

interface FloorWorkerScope {
  importScripts(...urls: string[]): void;
  close(): void;
  readonly [FLOOR_PIECE_URL_GLOBAL]: string;
}

const isFloorWorkerScope = (scope: object): scope is FloorWorkerScope =>
  "importScripts" in scope &&
  typeof scope.importScripts === "function" &&
  "close" in scope &&
  typeof scope.close === "function";

if (!isFloorWorkerScope(self)) throw new Error("Not a worker scope");
const workerScope = self;

void fillMissing(self, ZOTLIT_FLOOR, {
  floor: () => workerScope.importScripts(workerScope.zotlitFloorPiece),
})
  .then(async () => {
    const [{ serveZoteroReadsWeb }, { makeQueryJobRunner }] = await Promise.all(
      [
        import("@zotlit/zotero-reads/worker/serve-web.ts"),
        import("@zotlit/query-views/worker/item-query/job.ts"),
      ],
    );
    serveZoteroReadsWeb(self, {
      queryJobs: makeQueryJobRunner({
        yieldToForeground: true,
        meter: webQueryMeter,
      }),
    });
  })
  .catch((error: unknown) => {
    queueMicrotask(() => {
      throw error;
    });
    queueMicrotask(() => workerScope.close());
  });
