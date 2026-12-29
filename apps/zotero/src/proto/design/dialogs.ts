// PROTOTYPE. The two questions of file sync, with buttons that name the action.
import { LOGIN } from "./scenes.ts";

import { ask } from "#kit/dialogs.ts";
import { requireMessage } from "#lib/l10n.ts";

export async function confirmStop(window: Window): Promise<boolean> {
  return ask(window, {
    title: await requireMessage("zotlit-pane-stop-title"),
    message: await requireMessage("zotlit-pane-stop-message", {
      name: LOGIN.name,
    }),
    confirm: await requireMessage("zotlit-pane-stop-confirm"),
    cancel: await requireMessage("zotlit-pane-sync-cancel"),
  });
}

export async function confirmReplace(
  window: Window,
  server: string,
): Promise<boolean> {
  return ask(window, {
    title: await requireMessage("zotlit-pane-replace-title"),
    message: await requireMessage("zotlit-pane-replace-message", { server }),
    confirm: await requireMessage("zotlit-pane-replace-confirm"),
    cancel: await requireMessage("zotlit-pane-sync-cancel"),
  });
}
