import { it } from "@effect/vitest";
import { Effect } from "effect";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { describe, expect } from "vitest";

import { PARITY_USER } from "@zotlit/db/replica/parity-pair";

import { syncHarness } from "./__fixtures__/harness.ts";
import { MAX_CONCURRENT_REQUESTS } from "./index.ts";

setFlagsFromString("--no-opt");
setFlagsFromString("--no-maglev");
setFlagsFromString("--expose-gc");
const collectGarbage = runInNewContext("gc") as () => void;

const USER = `/users/${PARITY_USER.userID}`;

const isItemBatch = (request: {
  readonly path: string;
  readonly query?: Readonly<Record<string, unknown>>;
}) => request.path === `${USER}/items` && request.query?.itemKey !== undefined;

describe("the values a library pass retains", () => {
  it.effect(
    "releases the settings answer and its settings list before the first item page",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const held: { answer?: WeakRef<object>; settings?: WeakRef<object> } =
            {};
          const harness = yield* syncHarness({
            onAnswer: (path, answer) => {
              if (path !== `${USER}/settings`) return;
              held.answer = new WeakRef(answer as object);
              held.settings = new WeakRef((answer as { body: object }).body);
            },
          });
          harness.api.user.putSetting("tagColors", [
            { name: "to read", color: "#FF6666" },
          ]);
          const alive: { answer: boolean; settings: boolean }[] = [];
          harness.api.inject({
            match: isItemBatch,
            times: 1,
            before: () => {
              collectGarbage();
              alive.push({
                answer: held.answer?.deref() !== undefined,
                settings: held.settings?.deref() !== undefined,
              });
            },
          });

          yield* harness.download();

          expect(held.answer).toBeDefined();
          expect(alive).toEqual([{ answer: false, settings: false }]);
        }),
      ),
  );

  it.effect("releases the records of a round before the next round", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const records: WeakRef<object>[] = [];
        const harness = yield* syncHarness({
          budgetBytes: 512 * 1024,
          onAnswer: (path, answer) => {
            if (path !== `${USER}/items`) return;
            for (const record of (answer as { body: object[] }).body)
              records.push(new WeakRef(record));
          },
        });
        const alive: number[] = [];
        harness.api.inject({
          match: (request) =>
            isItemBatch(request) && records.length >= MAX_CONCURRENT_REQUESTS,
          before: () => {
            collectGarbage();
            alive.push(
              records.filter((record) => record.deref() !== undefined).length,
            );
          },
        });

        yield* harness.download();

        expect(alive).toEqual([0]);
      }),
    ),
  );
});
