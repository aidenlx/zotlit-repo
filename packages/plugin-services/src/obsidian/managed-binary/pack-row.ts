import type { SettingsKey } from "#obsidian/setting-tab/context.ts";
import type {
  SettingTabSyncEnv,
  SettingTabShape,
} from "#obsidian/setting-tab/effect-tab.ts";
import { Effect, Stream } from "effect";
import type { ButtonComponent, Setting, SettingDefinition } from "obsidian";

import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";

import type { PackBinaryApi } from "./pack-binary.ts";
import { packPrompt, runPackButton } from "./pack-prompt.ts";

import { paintEach } from "#obsidian/setting-tab/effect-tab.ts";

export type PackBinaryTag = Effect.Effect<
  Pick<PackBinaryApi<Disposable>, "check" | "changes" | "install" | "installs">,
  never,
  SettingTabSyncEnv
>;

export interface PackBinaryCopy {
  readonly id: string;
  readonly name: string;
  readonly desc: string;
  /** What works without the pack. */
  readonly fallback: string;
  readonly licence: {
    readonly text: string;
    readonly source: { readonly text: string; readonly url: string };
  };
}

export interface PackRowPrompt {
  readonly text: string;
  readonly button: { readonly label: string; readonly run: () => void } | null;
}

/** Adds the status line and the one button of a pack to `setting`, and returns the function that paints them. */
export function packPromptRow(
  setting: Setting,
  desc: DocumentFragment,
): (prompt: PackRowPrompt) => void {
  const statusEl = desc.createDiv({ attr: { role: "status" } });
  setting.setDesc(desc);
  let run: (() => void) | undefined;
  let button: ButtonComponent | undefined;
  setting.addButton((component) => {
    button = component.onClick(() => run?.());
  });
  return (prompt) => {
    statusEl.setText(prompt.text);
    run = prompt.button?.run;
    // Obsidian's style of a button overrides the `hidden` attribute.
    button?.buttonEl.toggle(prompt.button !== null);
    if (prompt.button) button?.setButtonText(prompt.button.label);
  };
}

export function packBinaryDefinition(
  tab: SettingTabShape,
  binary: PackBinaryTag,
  copy: PackBinaryCopy,
): SettingDefinition<SettingsKey> {
  return {
    id: copy.id,
    name: copy.name,
    desc: copy.desc,
    render: (setting) => {
      const api = tab.sync(binary);
      const readerId = tab.sync(PluginHost).manifest.id;
      const desc = createFragment();
      desc.append(copy.desc);
      desc.createDiv({ text: `${copy.licence.text} ` }).createEl("a", {
        text: copy.licence.source.text,
        href: copy.licence.source.url,
      });
      const paint = packPromptRow(setting, desc);
      paint({ text: packPrompt(null, "idle").text, button: null });
      return tab.mount(
        Effect.gen(function* () {
          yield* Effect.forkScoped(api.check);
          yield* paintEach(
            Stream.zipLatest(api.changes, api.installs),
            ([status, install]) => {
              const { text, button } = packPrompt(status, install);
              paint({
                text:
                  status.kind === "ready" ? text : `${text} ${copy.fallback}`,
                button: button && {
                  label: button.label,
                  run: () =>
                    runPackButton(button, {
                      readerId,
                      install: () => void tab.run(api.install),
                    }),
                },
              });
            },
          );
        }),
      );
    },
  };
}
