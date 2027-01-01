import { expect, it } from "@effect/vitest";
import { Context, Deferred, Effect, Queue, Stream } from "effect";
import { resolve } from "node:path";

import { runInElectron } from "@zotlit/electron-renderer";
import { obsidianSetup, obsidianStandIn } from "@zotlit/pdf-reader/test/vite";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { ZoteroLocalApi } from "@zotlit/plugin-services/obsidian/zotero-local-api/service.ts";
import { cannotFail } from "@zotlit/shared/cannot-fail";

import type { EditingRowPresses } from "./__fixtures__/editing-settings-row.browser.ts";
import type { EditingRowView } from "./editing-settings-row.ts";
import { followEditing } from "./editing-settings-row.ts";
import { CapabilityNotices } from "./notices.ts";
import { AnnotationRepository } from "./service.ts";

import { scopedSettingTab } from "#__fixtures__/setting-tab.ts";

function rowView() {
  const pressed = new Map<string, () => void>();
  const button = (verb: string) => ({
    onClick: (press: () => void) => pressed.set(verb, press),
  });
  return {
    press: (verb: keyof EditingRowView["buttons"]) => pressed.get(verb)!(),
    buttons: {
      check: button("check"),
      enable: button("enable"),
      forget: button("forget"),
    },
    show: () => {},
  };
}

it.effect(
  "keeps reading the remembered key after one keystore read fails",
  () =>
    Effect.gen(function* () {
      const changes = yield* Queue.unbounded<void>();
      const remembered = yield* Queue.unbounded<number>();
      let reads = 0;
      const { tab } = yield* scopedSettingTab(
        Context.make(
          AnnotationRepository,
          stubService<AnnotationRepository["Service"]>("AnnotationRepository", {
            capability: Effect.succeed({ kind: "writable" }),
            probe: Effect.void,
            capabilityChanges: Stream.fromQueue(changes),
          }),
        ).pipe(
          Context.add(
            ZoteroLocalApi,
            stubService<ZoteroLocalApi["Service"]>("ZoteroLocalApi", {
              remembered: Effect.suspend(() => {
                reads++;
                return Queue.offer(remembered, reads).pipe(
                  Effect.andThen(
                    reads === 1
                      ? cannotFail(
                          "The test makes one keystore read fail",
                          new Error("The keychain is locked"),
                        )
                      : Effect.succeed(true),
                  ),
                );
              }),
            }),
          ),
          Context.add(
            CapabilityNotices,
            stubService<CapabilityNotices["Service"]>("CapabilityNotices", {}),
          ),
        ),
      );
      const stop = tab.mount(
        followEditing({
          ...rowView(),
          run: (effect, label) => tab.run(effect, label),
        }),
      );
      yield* Effect.addFinalizer(() => Effect.sync(stop));
      const item = yield* Queue.take(remembered);
      expect(item).toBe(1);

      yield* Queue.offer(changes, undefined);
      const secondRead = yield* Queue.take(remembered);
      expect(secondRead).toBe(2);
    }),
);

it.effect("keeps the check running when it is pressed again", () =>
  Effect.gen(function* () {
    const gate = yield* Deferred.make<void>();
    const probes = yield* Queue.unbounded<void>();
    const ran = yield* Queue.unbounded<void>();
    const { tab } = yield* scopedSettingTab(
      Context.make(
        AnnotationRepository,
        stubService<AnnotationRepository["Service"]>("AnnotationRepository", {
          capability: Effect.succeed({
            kind: "read-only",
            reason: "local-api-disabled",
          }),
          probe: Queue.offer(probes, undefined).pipe(
            Effect.andThen(Deferred.await(gate)),
          ),
          capabilityChanges: Stream.never,
        }),
      ).pipe(
        Context.add(
          ZoteroLocalApi,
          stubService<ZoteroLocalApi["Service"]>("ZoteroLocalApi", {
            remembered: Effect.succeed(false),
          }),
        ),
        Context.add(
          CapabilityNotices,
          stubService<CapabilityNotices["Service"]>("CapabilityNotices", {}),
        ),
      ),
    );
    const view = rowView();
    const stop = tab.mount(
      followEditing({
        ...view,
        run: (effect, label) =>
          tab.run(
            effect.pipe(Effect.ensuring(Queue.offer(ran, undefined))),
            label,
          ),
      }),
    );
    yield* Effect.addFinalizer(() => Effect.sync(stop));
    yield* Queue.take(probes);

    view.press("check");
    yield* Queue.take(probes);

    view.press("check");
    yield* Queue.take(ran);

    const size = yield* Queue.size(probes);
    expect(size).toBe(0);
  }),
);

it("starts the work of each button of the row", async () => {
  const entry = resolve(
    import.meta.dirname,
    "__fixtures__/editing-settings-row.browser.ts",
  );
  const report = await runInElectron({
    entry,
    name: "editingRowTrial",
    marker: "EDITING_ROW_RESULT",
    plugins: [obsidianSetup(entry)],
    alias: obsidianStandIn,
  });

  expect(report).toEqual({
    check: ["check"],
    enable: ["enable"],
    forget: ["forget"],
  } satisfies EditingRowPresses);
}, 60_000);
