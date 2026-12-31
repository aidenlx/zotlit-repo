import { DateTime, Effect, FiberHandle, Queue, Stream } from "effect";
import type { ButtonComponent, Setting, SettingGroupItem } from "obsidian";

import { BaseNotice } from "@zotlit/obsidian-kit/notice.ts";
import { cn } from "@zotlit/obsidian-kit/utils.ts";
import { recover } from "@zotlit/plugin-kernel/effect-cause.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type {
  SettingsKey,
  SettingTabContext,
} from "@zotlit/plugin-services/obsidian/setting-tab/context.ts";
import { ZoteroLocalApi } from "@zotlit/plugin-services/obsidian/zotero-local-api/service.ts";

import { editingCapabilityCopy } from "./capability-copy.ts";
import type { EditingRowModel } from "./editing-settings-model.ts";
import { applyAction, editingRowModel } from "./editing-settings-model.ts";
import { CapabilityNotices } from "./notices.ts";
import { AnnotationRepository } from "./service.ts";

export function zoteroEditingRow(
  ctx: SettingTabContext,
): SettingGroupItem<SettingsKey> {
  return {
    id: "settings_zotero_editing",
    name: m.settings_zotero_editing_name(),
    desc: m.settings_zotero_editing_desc(),
    render: (setting) => renderEditingRow(setting, ctx),
  };
}

function renderEditingRow(
  setting: Setting,
  ctx: SettingTabContext,
): () => void {
  const desc = createFragment();
  const statusEl = createDiv({
    cls: cn("zt:font-medium zt:text-foreground"),
    attr: { role: "status" },
  });
  desc.append(statusEl);
  const detailEl = createSpan({ cls: cn("zt:block zt:text-(--text-muted)") });
  desc.append(detailEl);
  const rememberedEl = createDiv({
    cls: cn("zt:mt-1 zt:text-muted-foreground"),
    text: m.settings_zotero_editing_saved(),
  });
  desc.append(rememberedEl);
  setting.setDesc(desc);

  let enableButton: ButtonComponent | undefined;
  let checkButton: ButtonComponent | undefined;
  let forgetButton: ButtonComponent | undefined;
  setting
    .addButton((button) => {
      enableButton = button.setButtonText(m.settings_zotero_editing_enable());
      button.setCta();
    })
    .addButton((button) => {
      checkButton = button.setButtonText(m.settings_zotero_editing_check());
    })
    .addButton((button) => {
      forgetButton = button.setButtonText(m.settings_zotero_editing_forget());
    });

  return ctx.tab.mount(
    followEditing({
      run: (effect, label) => ctx.tab.run(effect, label),
      buttons: {
        check: checkButton,
        enable: enableButton,
        forget: forgetButton,
      },
      show: (model) => {
        statusEl.textContent = model.status.label;
        statusEl.classList.toggle(
          "mod-warning",
          model.status.tone === "warning",
        );
        detailEl.textContent = model.status.detail ?? "";
        detailEl.toggle(model.status.detail !== null);
        rememberedEl.toggle(model.tellsRemembered);
        applyAction(checkButton, model.check);
        applyAction(enableButton, model.enable);
        applyAction(forgetButton, model.forget);
      },
    }),
  );
}

type EditingVerb = "check" | "enable" | "forget";

export interface EditingRowView {
  readonly run: SettingTabContext["tab"]["run"];
  readonly buttons: Readonly<
    Record<EditingVerb, { onClick: (press: () => void) => unknown } | undefined>
  >;
  readonly show: (model: EditingRowModel) => void;
}

/** Follows the capability and the remembered key for as long as the row shows. */
export const followEditing = Effect.fn("followEditing")(function* ({
  buttons,
  run,
  show,
}: EditingRowView) {
  const repository = yield* AnnotationRepository;
  const localApi = yield* ZoteroLocalApi;
  const notices = yield* CapabilityNotices;
  const rereads = yield* Queue.unbounded<void>();
  let remembered = false;
  let checking = false;
  const countdown = yield* FiberHandle.make();
  const tick: Effect.Effect<boolean> = Effect.suspend(() => apply).pipe(
    Effect.delay("1 second"),
    Effect.repeat({ while: (countsDown) => countsDown }),
  );

  const apply = Effect.gen(function* () {
    const capability = yield* repository.capability;
    const model = editingRowModel({
      capability,
      checking,
      remembered,
      now: yield* DateTime.now,
    });
    show(model);
    if (model.countsDown) {
      yield* FiberHandle.run(countdown, tick, { onlyIfMissing: true });
    }
    return model.countsDown;
  });

  const runCheck = Effect.gen(function* () {
    checking = true;
    yield* apply;
    yield* repository.probe;
    const capability = yield* repository.capability;
    const now = yield* DateTime.now;
    const result = editingCapabilityCopy(capability, now);
    new BaseNotice({
      title: result.label,
      ...(result.detail ? { lines: [result.detail] } : {}),
    });
  }).pipe(
    Effect.ensuring(
      Effect.suspend(() => {
        checking = false;
        return apply.pipe(Effect.andThen(Queue.offer(rereads, undefined)));
      }),
    ),
  );
  const check = Effect.suspend(() => (checking ? Effect.void : runCheck));

  buttons.check?.onClick(
    () => void run(check, m.settings_failed_zotero_editing_check()),
  );
  buttons.forget?.onClick(
    () =>
      void run(
        localApi.forgetAuthorization.pipe(
          Effect.andThen(Queue.offer(rereads, undefined)),
        ),
        m.settings_failed_zotero_editing_forget(),
      ),
  );
  buttons.enable?.onClick(
    () =>
      void run(notices.allowEditing(), m.settings_failed_zotero_editing_enable()),
  );

  yield* apply;
  yield* Effect.forkScoped(repository.probe);
  yield* Stream.merge(
    Stream.make(undefined),
    Stream.merge(
      repository.capabilityChanges.pipe(Stream.tap(() => apply)),
      Stream.fromQueue(rereads),
    ),
  ).pipe(
    Stream.switchMap(() =>
      Stream.fromEffect(
        localApi.remembered.pipe(
          recover(
            (cause) =>
              Effect.logWarning(
                "Cannot read the Remembered Write Authorization",
                cause,
              ),
            Effect.sync(() => remembered),
          ),
        ),
      ),
    ),
    Stream.runForEach((value) => {
      remembered = value;
      return apply;
    }),
  );
});

declare module "@zotlit/plugin-services/obsidian/setting-tab/effect-tab.ts" {
  interface SettingTabServiceRegistry {
    AnnotationRepository: AnnotationRepository;
    CapabilityNotices: CapabilityNotices;
    ZoteroLocalApi: ZoteroLocalApi;
  }
}
