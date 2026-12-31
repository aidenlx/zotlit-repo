import type { NavigationPane } from "#obsidian/citekey-navigation/index.ts";
import { Effect } from "effect";
import type { Plugin } from "obsidian";

import type { EffectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { citekeyAtCursor } from "./extension.ts";
import type { CitekeyEditor } from "./service.ts";

export interface CitekeyEditorActionDeps {
  citekeyEditor: Pick<
    CitekeyEditor["Service"],
    "navigationEnabled" | "openCitekey"
  >;
  bridge: Pick<EffectBridge, "runSync" | "runPromiseExit">;
}

export function addCitekeyEditorActions(
  plugin: Pick<Plugin, "addCommand">,
  deps: CitekeyEditorActionDeps,
): void {
  addOpenCitekeyCommand(plugin, deps, {
    id: "open-citekey",
    name: m.command_open_citekey_name(),
    pane: false,
  });
  addOpenCitekeyCommand(plugin, deps, {
    id: "open-citekey-new-tab",
    name: m.command_open_citekey_new_tab_name(),
    pane: "tab",
  });
  addOpenCitekeyCommand(plugin, deps, {
    id: "open-citekey-right",
    name: m.command_open_citekey_right_name(),
    pane: "split",
  });
  addOpenCitekeyCommand(plugin, deps, {
    id: "open-citekey-window",
    name: m.command_open_citekey_window_name(),
    pane: "window",
  });
}

function addOpenCitekeyCommand(
  plugin: Pick<Plugin, "addCommand">,
  deps: CitekeyEditorActionDeps,
  command: { id: string; name: string; pane: NavigationPane },
): void {
  const open = (citekey: string) => {
    deps.bridge.runSync(
      Effect.logDebug("Citekey command opens note").pipe(
        Effect.annotateLogs({
          citekey,
          command: command.id,
          pane: command.pane,
        }),
        withLogCategory("citekey-editor"),
      ),
    );
    void deps.bridge.runPromiseExit(
      deps.citekeyEditor.openCitekey(citekey, command.pane),
    );
  };
  plugin.addCommand({
    id: command.id,
    name: command.name,
    editorCheckCallback(checking, editor) {
      if (!deps.bridge.runSync(deps.citekeyEditor.navigationEnabled))
        return false;
      const citekey = citekeyAtCursor(editor.cm);
      if (citekey === null) return false;
      if (checking) return true;
      if (typeof citekey === "string") open(citekey);
      else void citekey.then((key) => key !== null && open(key));
      return true;
    },
  });
}
