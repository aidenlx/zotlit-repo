import type { Stream } from "effect";
import { Effect, Option, Schema, SubscriptionRef } from "effect";

import type { NoticeContent } from "@zotlit/obsidian-kit/notice.ts";
import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { DeviceStorage } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { scopedBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { recover } from "@zotlit/plugin-kernel/effect-cause.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { PackBinaryRefusal } from "@zotlit/resource-pack/status.ts";

import type { PackInstall, PackInstallState } from "./pack-install.ts";
import type { PackPrompt } from "./pack-prompt.ts";
import { packPrompt, runPackButton } from "./pack-prompt.ts";

import { PACKS } from "#core/managed-binary/resource-pack.ts";

const decodeShown = Schema.decodeUnknownOption(Schema.Array(Schema.String));

export interface PackRepair {
  readonly installs: Stream.Stream<PackInstallState>;
  readonly install: Effect.Effect<void>;
  problemNotice(
    problem: PackBinaryRefusal,
    title: string,
  ): Effect.Effect<NoticeContent>;
  showProblem(problem: PackBinaryRefusal): Effect.Effect<void>;
}

export const makePackRepair = Effect.fnUntraced(function* ({
  state,
  run,
}: PackInstall) {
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
  const show = (prompt: PackPrompt) =>
    notifier.show(contentOf(prompt, m.notice_resource_pack({ pack: name })), {
      duration: 0,
    });
  const install: Effect.Effect<void> = Effect.flatMap(run(), (done) =>
    done ? Effect.void : Effect.asVoid(show(packPrompt(null, "failed"))),
  );
  return {
    installs: SubscriptionRef.changes(state),
    install,
    problemNotice: (problem, title) =>
      Effect.sync(() => contentOf(packPrompt(problem, "idle"), title)),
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
