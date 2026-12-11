import { fillMissing } from "@zotlit/plugin-kernel/worker/fills.ts";
import { ZOTLIT_FLOOR } from "@zotlit/plugin-kernel/worker/zotlit-floor.ts";
import type { FLOOR_PIECE_URL_GLOBAL } from "@zotlit/zotero-reads/contract/web-worker.ts";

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

export function startAfterFill(load: () => Promise<unknown>): void {
  fillMissing(self, ZOTLIT_FLOOR, {
    floor: () => workerScope.importScripts(workerScope.zotlitFloorPiece),
  })
    .then(load)
    .catch((error: unknown) => {
      // Thrown outside the promise, a failed start reaches the host as an error event.
      queueMicrotask(() => {
        throw error;
      });
      queueMicrotask(() => workerScope.close());
    });
}
