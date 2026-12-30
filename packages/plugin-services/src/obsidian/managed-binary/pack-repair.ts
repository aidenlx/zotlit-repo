import { Effect, Scope, Stream, SubscriptionRef } from "effect";

import type { NoticeContent } from "@zotlit/obsidian-kit/notice.ts";
import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { scopedBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { PackBinaryRefusal } from "@zotlit/resource-pack/status.ts";

import type { PackStatusApi } from "./pack-entry.ts";
import type { PackInstall, PackInstallState } from "./pack-install.ts";
import type { PackPrompt } from "./pack-prompt.ts";
import { packPrompt, runPackButton } from "./pack-prompt.ts";

import { PACKS } from "#core/managed-binary/resource-pack.ts";

export interface PackRepair {
  readonly installs: Stream.Stream<PackInstallState>;
  readonly install: Effect.Effect<void>;
  showNotice(problem: PackBinaryRefusal, title: string): Effect.Effect<void>;
}

export const makePackRepair = Effect.fnUntraced(function* (
  { state, run }: PackInstall,
  changes: PackStatusApi["changes"],
) {
  const scope = yield* Scope.Scope;
  const notifier = yield* Notifier;
  const { manifest } = yield* PluginHost;
  const bridge = yield* scopedBridge;
  const { name } = PACKS.pandoc;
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
  } satisfies PackRepair;
});
