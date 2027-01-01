// @vitest-environment happy-dom
import { expect, it } from "@effect/vitest";
import { Effect, Stream, SubscriptionRef } from "effect";
import type { App } from "obsidian";
import { onTestFinished, vi } from "vitest";

import {
  noticeContentOf,
  testNotifier,
} from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { testPluginHost } from "@zotlit/obsidian-kit/__fixtures__/plugin-host.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import type { PackInstallState } from "./pack-install.ts";
import { makePackRepair } from "./pack-repair.ts";

const repairOn = Effect.fnUntraced(function* (installs: boolean = true) {
  const notifier = testNotifier();
  let runs = 0;
  const repair = yield* makePackRepair(
    {
      state: yield* SubscriptionRef.make<PackInstallState>("idle"),
      run: Effect.sync(() => {
        runs += 1;
        return installs;
      }),
    },
    Stream.never,
  ).pipe(
    Effect.provide([
      notifier.layer,
      testPluginHost({
        app: stubService<App>("App", {}),
        manifest: { id: "zotlit" },
      }).layer,
    ]),
  );
  return {
    repair,
    runs: () => runs,
    notices: () =>
      notifier.notices.map(({ messages }) => noticeContentOf(messages[0])),
  };
});

it.effect(
  "installs the pack where an install repairs it, and opens the page of ZotLit for a newer pack",
  () =>
    Effect.gen(function* () {
      const open = vi.spyOn(window, "open").mockReturnValue(null);
      onTestFinished(() => open.mockRestore());
      const { repair, runs, notices } = yield* repairOn();
      const kinds = [
        "pack-absent",
        "pack-outdated",
        "pack-damaged",
        "plugin-outdated",
      ] as const;
      yield* Effect.forEach(
        kinds,
        (kind) => repair.showNotice({ kind }, "Export"),
        { concurrency: 1 },
      );

      for (const notice of notices()) notice?.actions?.[0]?.run();
      yield* Effect.yieldNow;

      expect(runs()).toBe(3);
      expect(open.mock.calls).toEqual([["obsidian://show-plugin?id=zotlit"]]);
    }).pipe(Effect.scoped),
);

it.effect.each([
  [true, 0],
  [false, 1],
] as const)(
  "after an install that ends with %s, shows %i notices to try again",
  ([installs, count]) =>
    Effect.gen(function* () {
      const { repair, notices } = yield* repairOn(installs);
      yield* repair.install;
      expect(notices()).toHaveLength(count);
    }).pipe(Effect.scoped),
);
