import { Effect } from "effect";
import type { App } from "obsidian";

import type { InteractiveCreationPorts } from "@zotlit/notes/obsidian/note-feature/creation-view.ts";
import { creationPorts } from "@zotlit/notes/obsidian/profile/dialogs.ts";
import type { ProfileDialogHost } from "@zotlit/notes/obsidian/profile/dialogs.ts";

export const mobileProfileHost = (app: App): ProfileDialogHost => ({
  app,
  installedStyles: Effect.undefined,
});

export const mobileCreation = (app: App): InteractiveCreationPorts =>
  creationPorts(mobileProfileHost(app), { recoveryApp: undefined });
