// @vitest-environment happy-dom
import { expect, it } from "@effect/vitest";
import { Context, DateTime, Deferred, Effect, Queue, Stream } from "effect";
import { TestClock } from "effect/testing";

import {
  ButtonComponent,
  renderRow,
} from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { SettingTabContext } from "@zotlit/plugin-services/obsidian/setting-tab/context.ts";
import { ZoteroLocalApi } from "@zotlit/plugin-services/obsidian/zotero-local-api/service.ts";
import { cannotFail } from "@zotlit/shared/cannot-fail";

import type { EditingCapability } from "./capability.ts";
import { editingRowModel } from "./editing-settings-model.ts";
import { zoteroEditingRow } from "./editing-settings-row.ts";
import { CapabilityNotices } from "./notices.ts";
import { AnnotationRepository } from "./service.ts";

import { deadlineAfter } from "#__fixtures__/annotation-repository/capability.ts";
import { scopedSettingTab } from "#__fixtures__/setting-tab.ts";

const NOW = DateTime.makeUnsafe("2026-09-16T15:52:21Z");

function descriptionOf({ desc }: { desc: unknown }): DocumentFragment {
  if (!(desc instanceof DocumentFragment))
    throw new Error("The row describes itself with plain text");
  return desc;
}

it("shows a manual connection check while the service retains its last result", () => {
  const model = editingRowModel({
    capability: { kind: "read-only", reason: "local-api-disabled" },
    remembered: true,
    checking: true,
    now: NOW,
  });
  expect(model.status.label).toBe(m.capability_probing());
  expect(model.check).toEqual({ shown: true, disabled: true });
  expect(model.enable.shown).toBe(false);
  expect(model.forget.disabled).toBe(true);
});

it("drops 'Allow editing' once editing is on", () => {
  expect(row({ kind: "writable" }).enable.shown).toBe(false);
  expect(row({ kind: "authorization-required" }).enable.shown).toBe(true);
});

it("reserves authorization for an available API and offers a separate connection check", () => {
  expect(
    row({ kind: "read-only", reason: "zotero-unavailable" }).enable,
  ).toEqual({ shown: false, disabled: true });
  expect(
    row({ kind: "read-only", reason: "local-api-disabled" }).check.shown,
  ).toBe(true);
  expect(row({ kind: "authorizing", awaiting: "zotero" }).enable.disabled).toBe(
    true,
  );
  expect(row({ kind: "authorizing", awaiting: "zotero" }).check.shown).toBe(
    false,
  );
  expect(row({ kind: "authorization-required" }).enable).toEqual({
    shown: true,
    disabled: false,
  });
});

it("offers 'Forget authorization' only while this device remembers one", () => {
  expect(row({ kind: "writable" }, true).forget).toEqual({
    shown: true,
    disabled: false,
  });
  expect(
    row({ kind: "read-only", reason: "zotero-unavailable" }, true).forget.shown,
  ).toBe(true);
  expect(row({ kind: "authorization-required" }).forget.shown).toBe(false);
});

it("redraws on a clock only while a cooldown runs", () => {
  expect(
    row({ kind: "cooldown", retryAfter: deadlineAfter(NOW, 30) }).countsDown,
  ).toBe(true);
  expect(row({ kind: "writable" }).countsDown).toBe(false);
  expect(row({ kind: "authorizing", awaiting: "zotero" }).countsDown).toBe(
    false,
  );
});

it.effect(
  "counts a cooldown down each second on the Effect clock and stops when it ends",
  () =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      let capability: EditingCapability = {
        kind: "cooldown",
        retryAfter: deadlineAfter(now, 3),
      };
      let reads = 0;
      const probed = yield* Deferred.make<void>();
      const { tab } = yield* scopedSettingTab(
        Context.make(
          AnnotationRepository,
          stubService<AnnotationRepository["Service"]>("AnnotationRepository", {
            capability: Effect.sync(() => {
              reads++;
              return capability;
            }),
            probe: Deferred.succeed(probed, undefined).pipe(Effect.asVoid),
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
      const item = zoteroEditingRow(
        stubService<SettingTabContext>("SettingTabContext", { tab }),
      );
      const setting = renderRow(item);
      yield* Effect.addFinalizer(() => Effect.sync(() => setting.cleanup?.()));
      const desc = () => descriptionOf(setting).textContent;

      yield* Deferred.await(probed);
      expect(desc()).toContain(m.capability_cooldown_detail({ seconds: 3 }));
      yield* TestClock.adjust("1 second");
      expect(desc()).toContain(m.capability_cooldown_detail({ seconds: 2 }));

      capability = { kind: "writable" };
      yield* TestClock.adjust("1 second");
      expect(desc()).toContain(m.capability_writable());
      const settled = reads;
      yield* TestClock.adjust("5 seconds");
      expect(reads).toBe(settled);
    }),
);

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
    const status = () =>
      descriptionOf(setting).querySelector('[role="status"]')?.textContent;
    yield* Queue.take(probes);

    check.click();
    yield* Queue.take(probes);
    expect(status()).toBe(m.capability_probing());
    check.click();
    yield* Queue.take(ran);
    expect(status()).toBe(m.capability_probing());
    const size = yield* Queue.size(probes);
    expect(size).toBe(0);
  }),
);

function row(capability: EditingCapability, remembered = false) {
  return editingRowModel({ capability, remembered, now: NOW });
}
