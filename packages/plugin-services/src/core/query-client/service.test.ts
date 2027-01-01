import { it } from "@effect/vitest";
import type { QueryKey } from "@tanstack/query-core";
import { Effect } from "effect";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { describe, expect, it as plainIt, vi } from "vitest";

import {
  queryClientsFixture,
  queryClientsOf,
} from "./__fixtures__/query-client.ts";
import type { Held } from "./service.ts";

setFlagsFromString("--expose-gc");
const collectGarbage = runInNewContext("gc") as () => void;

const KEY: QueryKey = ["read", "a"];
const PREFIX: QueryKey = ["read"];

describe("QueryClients", () => {
  it.effect("joins one first read and reports its commit", () =>
    Effect.gen(function* () {
      const queries = yield* queryClientsOf();
      yield* Effect.promise(async () => {
        const gate = Promise.withResolvers<string>();
        const read = vi.fn(() => gate.promise);
        const events: string[] = [];
        queries.bridge.runSync(
          queries.watch(PREFIX, {
            changed: (key) => events.push(`changed:${String(key[1])}`),
            settled: (key) => events.push(`settled:${String(key[1])}`),
          }),
        );

        const first = queries.bridge.runPromise(queries.ask(KEY, read));
        const joined = queries.bridge.runPromise(queries.ask(KEY, read));
        expect(queries.bridge.runSync(queries.peek(KEY))).toBeNull();
        gate.resolve("A");

        expect(await first).toBe("A");
        expect(await joined).toBe("A");
        expect(queries.bridge.runSync(queries.peek(KEY))).toMatchObject({
          value: "A",
          status: "fresh",
        });
        expect(read).toHaveBeenCalledOnce();
        expect(events).toEqual(["changed:a", "settled:a"]);
      });
    }),
  );

  it.effect("names every key under a prefix that holds a read", () =>
    Effect.gen(function* () {
      const queries = yield* queryClientsOf();
      yield* Effect.promise(async () => {
        await queries.bridge.runPromise(
          queries.ask(KEY, () => Promise.resolve("A")),
        );
        await queries.bridge.runPromise(
          queries.ask(["read", "b"], () => Promise.resolve("B")),
        );
        await queries.bridge.runPromise(
          queries.ask(["other", "c"], () => Promise.resolve("C")),
        );

        expect(
          queries.bridge
            .runSync(queries.keysUnder(PREFIX))
            .toSorted((a, b) => a.join().localeCompare(b.join())),
        ).toEqual([
          ["read", "a"],
          ["read", "b"],
        ]);
        expect(queries.bridge.runSync(queries.keysUnder(["nothing"]))).toEqual(
          [],
        );
      });
    }),
  );

  it.effect("serves the held value while one fresh read replaces it", () =>
    Effect.gen(function* () {
      const queries = yield* queryClientsOf();
      yield* Effect.promise(async () => {
        await queries.bridge.runPromise(
          queries.ask(KEY, () => Promise.resolve("old")),
        );
        queries.bridge.runSync(queries.invalidate(KEY));
        const gate = Promise.withResolvers<string>();

        const reading = queries.bridge.runPromise(
          queries.ask(KEY, () => gate.promise),
        );
        const stale = queries.bridge.runSync(queries.peek<string>(KEY));
        expect(stale).toMatchObject({ value: "old", status: "revalidating" });

        gate.resolve("new");
        expect(await stale?.settled).toBe("new");
        expect(await reading).toBe("new");
        expect(queries.bridge.runSync(queries.peek(KEY))).toMatchObject({
          value: "new",
          status: "fresh",
        });
      });
    }),
  );

  it.effect(
    "discards an unsettled first read cancelled before its commit",
    () =>
      Effect.gen(function* () {
        const queries = yield* queryClientsOf();
        yield* Effect.promise(async () => {
          const first = Promise.withResolvers<string>();
          const read = vi
            .fn<() => Promise<string>>()
            .mockReturnValueOnce(first.promise)
            .mockReturnValue(Promise.resolve("new"));
          const superseded = queries.bridge.runPromise(queries.read(KEY, read));

          queries.bridge.runSync(queries.invalidate(KEY));
          first.resolve("old");

          expect(await superseded).toBe("new");
          expect(read).toHaveBeenCalledTimes(2);
          expect(queries.bridge.runSync(queries.peek(KEY))).toMatchObject({
            value: "new",
            status: "fresh",
          });
        });
      }),
  );

  it.effect(
    "answers an ask whose first read was cancelled with the read that replaced it",
    () =>
      Effect.gen(function* () {
        const queries = yield* queryClientsOf();
        yield* Effect.promise(async () => {
          const first = Promise.withResolvers<string>();
          const read = vi
            .fn<() => Promise<string>>()
            .mockReturnValueOnce(first.promise)
            .mockReturnValue(Promise.resolve("new"));
          const superseded = queries.bridge.runPromise(queries.ask(KEY, read));

          queries.bridge.runSync(queries.invalidate(KEY));
          first.resolve("old");

          expect(await superseded).toBe("new");
          expect(read).toHaveBeenCalledTimes(2);
        });
      }),
  );

  it.effect(
    "answers the reader that started a cancelled revalidation with its replacement",
    () =>
      Effect.gen(function* () {
        const queries = yield* queryClientsOf();
        yield* Effect.promise(async () => {
          await queries.bridge.runPromise(
            queries.ask(KEY, () => Promise.resolve("v1")),
          );
          queries.bridge.runSync(queries.invalidate(KEY));
          const superseded = Promise.withResolvers<string>();
          const read = vi
            .fn<() => Promise<string>>()
            .mockReturnValueOnce(superseded.promise)
            .mockReturnValue(Promise.resolve("v3"));
          const asking = queries.bridge.runPromise(queries.ask(KEY, read));

          queries.bridge.runSync(queries.invalidate(KEY));
          superseded.resolve("v2");

          expect(await asking).toBe("v3");
          expect(read).toHaveBeenCalledTimes(2);
          expect(queries.bridge.runSync(queries.peek(KEY))).toMatchObject({
            value: "v3",
            status: "fresh",
          });
        });
      }),
  );

  it.effect(
    "ends the failure cooldown when an invalidation says the inputs moved",
    () =>
      Effect.gen(function* () {
        const queries = yield* queryClientsOf();
        yield* Effect.promise(async () => {
          const failing = vi.fn(() => Promise.reject(new Error("unreadable")));
          expect(
            await queries.bridge.runPromise(queries.ask(KEY, failing)),
          ).toBeNull();

          queries.bridge.runSync(queries.invalidate(KEY));

          expect(
            await queries.bridge.runPromise(
              queries.ask(KEY, () => Promise.resolve("new")),
            ),
          ).toBe("new");
          expect(queries.bridge.runSync(queries.peek(KEY))).toMatchObject({
            value: "new",
            status: "fresh",
          });
        });
      }),
  );

  it.effect(
    "answers a read the client released with nothing, reading once",
    () =>
      Effect.gen(function* () {
        const queries = yield* queryClientsOf();
        yield* Effect.promise(async () => {
          const gate = Promise.withResolvers<string>();
          const read = vi.fn(() => gate.promise);

          const reading = queries.bridge.runPromise(queries.read(KEY, read));
          await queries[Symbol.asyncDispose]();
          gate.resolve("released");

          expect(await reading).toBeNull();
          expect(read).toHaveBeenCalledOnce();
        });
      }),
  );

  it.effect(
    "keeps a failed replacement as the held value and re-reads after the cooldown",
    () =>
      Effect.gen(function* () {
        const queries = yield* queryClientsOf();
        yield* Effect.promise(async () => {
          await queries.bridge.runPromise(
            queries.ask(KEY, () => Promise.resolve("old")),
          );
          queries.bridge.runSync(queries.invalidate(KEY));
          const failing = vi.fn(() => Promise.reject(new Error("unreadable")));

          expect(
            await queries.bridge.runPromise(queries.ask(KEY, failing)),
          ).toBeNull();
          expect(queries.bridge.runSync(queries.peek(KEY))).toMatchObject({
            value: "old",
            status: "failed",
          });
          expect(
            await queries.bridge.runPromise(queries.read(KEY, failing)),
          ).toBe("old");

          expect(
            await queries.bridge.runPromise(queries.ask(KEY, failing)),
          ).toBe("old");
          expect(failing).toHaveBeenCalledOnce();

          await queries.passCooldown();
          expect(
            await queries.bridge.runPromise(
              queries.ask(KEY, () => Promise.resolve("new")),
            ),
          ).toBe("new");
          expect(queries.bridge.runSync(queries.peek(KEY))).toMatchObject({
            value: "new",
            status: "fresh",
          });
        });
      }),
  );

  it.effect.each(["remove", "dispose"] as const)(
    "keeps a cancelled read released after %s",
    (release) =>
      Effect.gen(function* () {
        const queries = yield* queryClientsOf();
        yield* Effect.promise(async () => {
          const gate = Promise.withResolvers<string>();
          const read = vi.fn(() => gate.promise);
          const reading = queries.bridge.runPromise(queries.read(KEY, read));

          queries.bridge.runSync(queries.invalidate(KEY));
          if (release === "dispose") await queries[Symbol.asyncDispose]();
          else queries.client.removeQueries({ queryKey: KEY });
          gate.resolve("released");

          expect(await reading).toBeNull();
          expect(read).toHaveBeenCalledOnce();
          expect(queries.bridge.runSync(queries.peek(KEY))).toBeNull();
        });
      }),
  );

  plainIt(
    "lets go of a read whose query is removed while it is in flight",
    async () => {
      await using queries = queryClientsFixture();
      const gate = Promise.withResolvers<string>();
      let reading: Promise<string | null> | undefined;
      const reader = ((): WeakRef<object> => {
        const read = () => gate.promise;
        reading = queries.bridge.runPromise(queries.read(KEY, read));
        return new WeakRef(read);
      })();

      queries.client.removeQueries({ queryKey: KEY });
      gate.resolve("after the removal");

      expect(await reading).toBeNull();

      await expect
        .poll(() => {
          collectGarbage();
          return reader.deref() === undefined;
        })
        .toBe(true);
    },
  );

  plainIt(
    "lets go of a read that was in flight when the queries were released",
    async () => {
      const queries = queryClientsFixture();
      const gate = Promise.withResolvers<string>();
      let reading: Promise<string | null> | undefined;
      const reader = ((): WeakRef<object> => {
        const read = () => gate.promise;
        reading = queries.bridge.runPromise(queries.read(KEY, read));
        return new WeakRef(read);
      })();

      await queries[Symbol.asyncDispose]();
      gate.resolve("after the release");

      await expect(reading).rejects.toMatchObject({ name: "AbortError" });

      await expect
        .poll(() => {
          collectGarbage();
          return reader.deref() === undefined;
        })
        .toBe(true);
    },
  );

  it.effect(
    "keeps a released reader separate from a new query with the same key",
    () =>
      Effect.gen(function* () {
        const queries = yield* queryClientsOf();
        yield* Effect.promise(async () => {
          const gate = Promise.withResolvers<string>();
          const reading = queries.bridge.runPromise(
            queries.read(KEY, () => gate.promise),
          );
          queries.bridge.runSync(queries.invalidate(KEY));
          queries.client.removeQueries({ queryKey: KEY });
          const replacement = queries.bridge.runPromise(
            queries.read(KEY, () => Promise.resolve("new file")),
          );
          gate.resolve("deleted file");

          expect(await reading).toBeNull();
          expect(await replacement).toBe("new file");
          expect(queries.bridge.runSync(queries.peek(KEY))?.value).toBe(
            "new file",
          );
        });
      }),
  );

  it.effect(
    "keeps a failed first read pending and reads again after the cooldown",
    () =>
      Effect.gen(function* () {
        const queries = yield* queryClientsOf();
        yield* Effect.promise(async () => {
          const failing = vi.fn(() => Promise.reject(new Error("unreadable")));
          const settlements: (Held<string> | null)[] = [];
          queries.bridge.runSync(
            queries.watch<string>(PREFIX, {
              settled: (_key, held) => settlements.push(held),
            }),
          );

          expect(
            await queries.bridge.runPromise(queries.ask(KEY, failing)),
          ).toBeNull();
          expect(queries.bridge.runSync(queries.peek(KEY))).toBeNull();
          expect(settlements).toEqual([null]);

          expect(
            await queries.bridge.runPromise(queries.ask(KEY, failing)),
          ).toBeNull();
          expect(failing).toHaveBeenCalledOnce();

          await queries.passCooldown();
          expect(
            await queries.bridge.runPromise(
              queries.ask(KEY, () => Promise.resolve("new")),
            ),
          ).toBe("new");
          expect(queries.bridge.runSync(queries.peek(KEY))).toMatchObject({
            value: "new",
            status: "fresh",
          });
          expect(settlements).toEqual([
            null,
            expect.objectContaining({ value: "new", status: "fresh" }),
          ]);
        });
      }),
  );

  it.effect(
    "shares one failed attempt between display and composing reads",
    () =>
      Effect.gen(function* () {
        const queries = yield* queryClientsOf();
        yield* Effect.promise(async () => {
          await queries.bridge.runPromise(
            queries.ask(KEY, () => Promise.resolve("old")),
          );
          queries.bridge.runSync(queries.invalidate(KEY));
          const error = new Error("unreadable");
          const gate = Promise.withResolvers<string>();
          const read = vi.fn(() => gate.promise);
          const composed = queries.bridge.runPromise(
            queries.readFresh(KEY, read),
          );
          const rejected = expect(composed).rejects.toMatchObject({
            _tag: "HeldReadFailed",
            cause: error,
          });
          const displayed = queries.bridge.runPromise(queries.read(KEY, read));
          gate.reject(error);

          await rejected;
          expect(await displayed).toBe("old");
          await expect(
            queries.bridge.runPromise(queries.readFresh(KEY, read)),
          ).rejects.toMatchObject({ _tag: "HeldReadFailed", cause: error });
          expect(read).toHaveBeenCalledOnce();
          await queries.passCooldown();
          expect(
            await queries.bridge.runPromise(
              queries.readFresh(KEY, () => Promise.resolve("new")),
            ),
          ).toBe("new");
        });
      }),
  );

  it.effect(
    "aborts a composing caller without cancelling the shared read",
    () =>
      Effect.gen(function* () {
        const queries = yield* queryClientsOf();
        yield* Effect.promise(async () => {
          const controller = new AbortController();
          const gate = Promise.withResolvers<string>();
          const read = vi.fn(() => gate.promise);
          const rejected = expect(
            queries.bridge.runPromise(queries.readFresh(KEY, read), {
              signal: controller.signal,
            }),
          ).rejects.toMatchObject({ name: "AbortError" });
          const displayed = queries.bridge.runPromise(queries.read(KEY, read));
          controller.abort();
          await rejected;
          gate.resolve("shared");
          expect(await displayed).toBe("shared");
          expect(read).toHaveBeenCalledOnce();
        });
      }),
  );

  it.effect("rejects a composing read when its query is released", () =>
    Effect.gen(function* () {
      const queries = yield* queryClientsOf();
      yield* Effect.promise(async () => {
        const gate = Promise.withResolvers<string>();
        const rejected = expect(
          queries.bridge.runPromise(queries.readFresh(KEY, () => gate.promise)),
        ).rejects.toMatchObject({ name: "AbortError" });
        queries.bridge.runSync(queries.invalidate(KEY));
        queries.client.removeQueries({ queryKey: KEY });
        gate.resolve("released");
        await rejected;
        expect(queries.bridge.runSync(queries.peek(KEY))).toBeNull();
      });
    }),
  );

  it.effect(
    "keeps the identity of an equal value and reports the settlement alone",
    () =>
      Effect.gen(function* () {
        const queries = yield* queryClientsOf();
        yield* Effect.promise(async () => {
          queries.client.setQueryDefaults(PREFIX, {
            structuralSharing: (held, next) =>
              (held as { text: string } | undefined)?.text ===
              (next as { text: string }).text
                ? held
                : next,
          });
          const first = await queries.bridge.runPromise(
            queries.ask(KEY, () => Promise.resolve({ text: "same" })),
          );
          const events: string[] = [];
          queries.bridge.runSync(
            queries.watch(PREFIX, {
              changed: () => events.push("changed"),
              settled: () => events.push("settled"),
            }),
          );

          queries.bridge.runSync(queries.invalidate(KEY));
          const refreshed = await queries.bridge.runPromise(
            queries.ask(KEY, () => Promise.resolve({ text: "same" })),
          );

          expect(refreshed).toBe(first);
          expect(queries.bridge.runSync(queries.peek(KEY))?.value).toBe(first);
          expect(events).toEqual(["settled"]);
        });
      }),
  );

  it.effect(
    "marks every held value stale under one prefix and releases them on disposal",
    () =>
      Effect.gen(function* () {
        const queries = yield* queryClientsOf();
        yield* Effect.promise(async () => {
          const other: QueryKey = ["read", "b"];
          await queries.bridge.runPromise(
            queries.ask(KEY, () => Promise.resolve("A")),
          );
          await queries.bridge.runPromise(
            queries.ask(other, () => Promise.resolve("B")),
          );

          queries.bridge.runSync(queries.invalidate(PREFIX));
          const read = vi.fn(() => Promise.resolve("fresh A"));
          expect(await queries.bridge.runPromise(queries.ask(KEY, read))).toBe(
            "fresh A",
          );
          expect(
            await queries.bridge.runPromise(
              queries.ask(other, () => Promise.resolve("fresh B")),
            ),
          ).toBe("fresh B");
          expect(read).toHaveBeenCalledOnce();

          await queries[Symbol.asyncDispose]();
          expect(queries.bridge.runSync(queries.peek(KEY))).toBeNull();
          expect(queries.bridge.runSync(queries.peek(other))).toBeNull();
        });
      }),
  );
});
