import { Effect, Option, Schema, Scope, Stream, SubscriptionRef } from "effect";

import type { NoticeContent } from "@zotlit/obsidian-kit/notice.ts";
import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { DeviceStorage } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { scopedBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { recover } from "@zotlit/plugin-kernel/effect-cause.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { PackBinaryRefusal } from "@zotlit/resource-pack/status.ts";

import type { PackStatusApi } from "./pack-entry.ts";
import type { PackInstall, PackInstallState } from "./pack-install.ts";
import type { PackPrompt } from "./pack-prompt.ts";
import { packPrompt, runPackButton } from "./pack-prompt.ts";

import { PACKS } from "#core/managed-binary/resource-pack.ts";

const decodeShown = Schema.decodeUnknownOption(Schema.Array(Schema.String));

export interface PackRepair {
  readonly installs: Stream.Stream<PackInstallState>;
  readonly install: Effect.Effect<void>;
  showNotice(problem: PackBinaryRefusal, title: string): Effect.Effect<void>;
  showProblem(problem: PackBinaryRefusal): Effect.Effect<void>;
}

export const makePackRepair = Effect.fnUntraced(function* (
  { state, run }: PackInstall,
  changes: PackStatusApi["changes"],
) {
  const scope = yield* Scope.Scope;
  const notifier = yield* Notifier;
  const storage = yield* DeviceStorage;
  const { manifest } = yield* PluginHost;
  const bridge = yield* scopedBridge;
  const { name, noticeKey } = PACKS.pandoc;
  const contentOf = (
    { text, button }: PackPrompt,
    title: string,
  ): NoticeContent => ({
    title,
    lines: [text],
    ...(button && {
      actions: [
        {
          label: button.label,
          run: () =>
            runPackButton(button, {
              readerId: manifest.id,
              install: () => bridge.runAndForget(install),
            }),
        },
      ],
    }),
  });
  const untilReady = changes.pipe(
    Stream.takeUntil(({ kind }) => kind === "ready"),
    Stream.runDrain,
  );
  const show = (
    prompt: PackPrompt,
    title: string = m.notice_resource_pack({ pack: name }),
  ) =>
    Effect.acquireUseRelease(
      notifier.show(contentOf(prompt, title), { duration: 0 }),
      () => untilReady,
      (notice) => notice.hide,
    ).pipe(Effect.forkIn(scope, { startImmediately: true }), Effect.asVoid);
  const install: Effect.Effect<void> = Effect.flatMap(run, (done) =>
    done ? Effect.void : show(packPrompt(null, "failed")),
  );
  return {
    installs: SubscriptionRef.changes(state),
    install,
    showNotice: (problem, title) => show(packPrompt(problem, "idle"), title),
    showProblem: Effect.fn("PackRepair.showProblem")(
      function* (problem) {
        if (problem.kind === "failed") return;
        const loaded = yield* storage.load(noticeKey);
        const shown = Option.getOrElse(
          decodeShown(loaded),
          (): readonly string[] => [],
        );
        if (shown.includes(problem.kind)) return;
        yield* storage.save(noticeKey, [...shown, problem.kind]);
        yield* show(packPrompt(problem, "idle"));
      },
      recover(
        (cause) => Effect.logWarning("Could not show the pack notice", cause),
        Effect.void,
      ),
    ),
  } satisfies PackRepair;
});
