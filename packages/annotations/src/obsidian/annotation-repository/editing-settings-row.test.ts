// @vitest-environment happy-dom
import { expect, it } from "@effect/vitest";
import { Context, Deferred, Effect, Queue, Stream } from "effect";

import {
  ButtonComponent,
  renderRow,
} from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { SettingTabContext } from "@zotlit/plugin-services/obsidian/setting-tab/context.ts";
import { ZoteroLocalApi } from "@zotlit/plugin-services/obsidian/zotero-local-api/service.ts";
import { cannotFail } from "@zotlit/shared/cannot-fail";

import { zoteroEditingRow } from "./editing-settings-row.ts";
import { CapabilityNotices } from "./notices.ts";
import { AnnotationRepository } from "./service.ts";

import { scopedSettingTab } from "#__fixtures__/setting-tab.ts";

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
      const setting = renderRow(
        zoteroEditingRow(
          stubService<SettingTabContext>("SettingTabContext", { tab }),
        ),
      );
      yield* Effect.addFinalizer(() => Effect.sync(() => setting.cleanup?.()));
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
    const setting = renderRow(
      zoteroEditingRow(
        stubService<SettingTabContext>("SettingTabContext", {
          tab: {
            ...tab,
            run: (effect, label) =>
              tab.run(
                effect.pipe(Effect.ensuring(Queue.offer(ran, undefined))),
                label,
              ),
          },
        }),
      ),
    );
    yield* Effect.addFinalizer(() => Effect.sync(() => setting.cleanup?.()));
    const check = setting.components.find(
      (control): control is ButtonComponent =>
        control instanceof ButtonComponent &&
        control.text === m.settings_zotero_editing_check(),
    )!;
    yield* Queue.take(probes);

    check.click();
    yield* Queue.take(probes);

    check.click();
    yield* Queue.take(ran);

    const size = yield* Queue.size(probes);
    expect(size).toBe(0);
  }),
);
