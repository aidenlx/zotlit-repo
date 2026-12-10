import { inflateRawSync } from "node:zlib";
import { expect, it } from "vitest";

import { floorScope } from "@zotlit/plugin-kernel/__fixtures__/floor-scope.ts";
import { missingFloorApis } from "@zotlit/plugin-kernel/worker/fills.ts";
import { embeddedWorker } from "@zotlit/scripts/shell/embedded-worker";

import { READER_FLOOR } from "./floor.ts";

import { floorPieceRoot } from "#scripts/floor-build.ts";

async function builtPiece(): Promise<string> {
  const options = floorPieceRoot("production");
  const load = embeddedWorker(options).load as (
    this: unknown,
    id: string,
  ) => Promise<string>;
  const module = await load.call(
    {
      addWatchFile: () => {},
      error: (message: string) => {
        throw new Error(message);
      },
    },
    `\0${options.id}`,
  );
  const base64 = JSON.parse(
    module.replace(/^export default \(\) => /, "").replace(/;$/, ""),
  ) as string;
  return inflateRawSync(Buffer.from(base64, "base64")).toString();
}

it("gives every API of the Reader's floor to a WebView at the floor", async () => {
  const { scope, run } = floorScope(READER_FLOOR);
  expect(missingFloorApis(scope, READER_FLOOR)).toEqual(
    missingFloorApis({}, READER_FLOOR),
  );
  run(await builtPiece());
  expect(missingFloorApis(scope, READER_FLOOR)).toEqual([]);
  expect(
    run(`{
      const done = [];
      const stack = new DisposableStack();
      stack.defer(() => done.push("disposed"));
      stack[Symbol.dispose]();
      done.push(new Map().getOrInsert("key", "value"));
      done;
    }`),
  ).toEqual(["disposed", "value"]);
}, 120_000);
