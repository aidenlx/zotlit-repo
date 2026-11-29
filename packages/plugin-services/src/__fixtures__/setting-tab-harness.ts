import { Cause, Context, Effect, Exit, Layer, Queue, Scope } from "effect";
import { onTestFinished } from "vitest";

import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import {
  makeSettingTab,
  SettingTabPaints,
} from "#obsidian/setting-tab/effect-tab.ts";
import type { SettingTab, SettingTabEnv, SettingTabShape } from "#obsidian/setting-tab/effect-tab.ts";

export type UnimplementedTabServices = Exclude<SettingTabEnv, SettingTab | Notifier>;

function readiness() {
  const checks = new Set<() => void>();
  return {
    notify: () => {
      for (const check of checks) check();
    },
    until: (ready: () => boolean) =>
      Effect.callback<void>((resume) => {
        const check = () => {
          if (!ready()) return;
          checks.delete(check);
          resume(Effect.void);
        };
        checks.add(check);
        check();
        return Effect.sync(() => {
          checks.delete(check);
        });
      }),
  };
}

const holds = (assert: () => void) => {
  try {
    assert();
    return true;
  } catch {
    return false;
  }
};

export function settingTabHarness(
  unimplemented: Layer.Layer<UnimplementedTabServices>,
) {
  const scopedSettingTab = Effect.fnUntraced(function* (
    services: Context.Context<never> = Context.empty(),
    { update = () => {} }: { update?: () => void } = {},
  ) {
    const notifier = testNotifier();
    const paints = readiness();
    let count = 0;
    const tab: SettingTabShape = yield* makeSettingTab(update).pipe(
      Effect.provideContext(services),
      Effect.provideService(Notifier, notifier.service),
      Effect.provideService(SettingTabPaints, {
        painted: () => {
          count += 1;
          paints.notify();
        },
      }),
      Effect.provide(unimplemented),
    );
    const painted = (assert: (paints: number) => void) =>
      paints.until(() => holds(() => assert(count)));
    return { tab, notices: notifier.notices, painted };
  });

  const rebuildingSettingTab = Effect.fnUntraced(function* (
    layer: Layer.Layer<never>,
    { close = () => {} }: { close?: () => void } = {},
  ) {
    const services = yield* Layer.build(
      Layer.merge(
        layer,
        Layer.succeed(
          PluginHost,
          stubService<PluginHost["Service"]>("PluginHost", {
            closeSettings: Effect.sync(close),
          }),
        ),
      ),
    );
    const rebuilt = yield* Queue.unbounded<void>();
    const { tab, notices, painted } = yield* scopedSettingTab(services, {
      update: () => Queue.offerUnsafe(rebuilt, undefined),
    });
    return { tab, notices, painted, rebuilt };
  });

  function testSettingTab(...args: Parameters<typeof scopedSettingTab>) {
    const scope = Scope.makeUnsafe();
    onTestFinished(() => Effect.runPromise(Scope.close(scope, Exit.void)));
    return Effect.runSync(
      scopedSettingTab(...args).pipe(Effect.provideService(Scope.Scope, scope)),
    );
  }

  return { scopedSettingTab, rebuildingSettingTab, testSettingTab };
}

export interface RecordedRun {
  readonly exit: Exit.Exit<unknown, unknown>;
  readonly label: string | undefined;
}

export function recordingRuns(tab: SettingTabShape) {
  const runs: RecordedRun[] = [];
  const ended = readiness();
  const run: SettingTabShape["run"] = (effect, label) =>
    tab.run(
      effect.pipe(
        Effect.onExit((exit) =>
          Effect.sync(() => {
            runs.push({ exit, label });
            ended.notify();
          }),
        ),
      ),
      label,
    );
  return {
    tab: { ...tab, run },
    runs: runs as readonly RecordedRun[],
    ran: (count: number) => ended.until(() => runs.length >= count),
  };
}

export const failureOf = ({ exit }: RecordedRun) =>
  Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;

