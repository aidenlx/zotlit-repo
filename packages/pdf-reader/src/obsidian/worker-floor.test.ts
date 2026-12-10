import { inflateRawSync } from "node:zlib";
import { expect, it } from "vitest";

import { floorScope } from "@zotlit/plugin-kernel/__fixtures__/floor-scope.ts";
import { missingFloorApis } from "@zotlit/plugin-kernel/worker/fills.ts";

import workerSource from "#/generated/worker-source.ts";
import { WORKER_FLOOR } from "#build/worker-floor.ts";

it("gives every API of the worker's floor to a pdf.js worker at the floor", () => {
  const { scope, run } = floorScope(WORKER_FLOOR, {
    TextDecoder,
    TextEncoder,
  });
  expect(missingFloorApis(scope, WORKER_FLOOR)).toEqual(
    missingFloorApis({}, WORKER_FLOOR),
  );
  run(inflateRawSync(Buffer.from(workerSource, "base64")).toString());
  expect(missingFloorApis(scope, WORKER_FLOOR)).toEqual([]);
  expect(run("typeof pdfjsWorker.WorkerMessageHandler")).toBe("function");
});
