import { Context, Effect, Stream } from "effect";

import {
  ButtonComponent,
  renderRow,
} from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { SettingTabContext } from "@zotlit/plugin-services/obsidian/setting-tab/context.ts";
import type { SettingTabEnv } from "@zotlit/plugin-services/obsidian/setting-tab/effect-tab.ts";
import { ZoteroLocalApi } from "@zotlit/plugin-services/obsidian/zotero-local-api/service.ts";

import { zoteroEditingRow } from "#obsidian/annotation-repository/editing-settings-row.ts";
import { CapabilityNotices } from "#obsidian/annotation-repository/notices.ts";
import { AnnotationRepository } from "#obsidian/annotation-repository/service.ts";

type Work = "check" | "enable" | "forget";

export type EditingRowPresses = Readonly<Record<Work, readonly Work[]>>;

export async function run(): Promise<EditingRowPresses> {
  const opened = Promise.withResolvers<void>();
  const started: Work[] = [];
  const starts = (work: Work) => Effect.sync(() => void started.push(work));
  const services = Context.make(
    AnnotationRepository,
    stubService<AnnotationRepository["Service"]>("AnnotationRepository", {
      capability: Effect.succeed({ kind: "writable" }),
      probe: starts("check").pipe(
        Effect.andThen(Effect.sync(() => opened.resolve())),
      ),
      capabilityChanges: Stream.never,
    }),
  ).pipe(
    Context.add(
      ZoteroLocalApi,
      stubService<ZoteroLocalApi["Service"]>("ZoteroLocalApi", {
        remembered: Effect.succeed(true),
        forgetAuthorization: starts("forget"),
      }),
    ),
    Context.add(
      CapabilityNotices,
      stubService<CapabilityNotices["Service"]>("CapabilityNotices", {
        allowEditing: () => starts("enable"),
      }),
    ),
  ) as Context.Context<SettingTabEnv>;
  let pressed = Promise.resolve();
  const row = renderRow(
    zoteroEditingRow(
      stubService<SettingTabContext>("SettingTabContext", {
        tab: stubService<SettingTabContext["tab"]>("SettingTab", {
          mount: (effect) => {
            Effect.runForkWith(services)(Effect.scoped(effect));
            return () => {};
          },
          run: (effect) => {
            pressed = Effect.runPromiseWith(services)(Effect.asVoid(effect));
            return pressed;
          },
        }),
      }),
    ),
  );
  await opened.promise;

  const press = async (label: string) => {
    started.length = 0;
    row.components
      .find(
        (control): control is ButtonComponent =>
          control instanceof ButtonComponent && control.text === label,
      )!
      .click();
    await pressed;
    return [...started];
  };
  return {
    check: await press(m.settings_zotero_editing_check()),
    enable: await press(m.settings_zotero_editing_enable()),
    forget: await press(m.settings_zotero_editing_forget()),
  };
}
