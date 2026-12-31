import type { InteractiveCreationPorts } from "#obsidian/note-feature/creation-view.ts";
import type { ProfileDialogHost } from "#obsidian/profile/dialogs.ts";
import type { App } from "obsidian";

import { installedStyles } from "./installed-styles.ts";

import { creationPorts } from "#obsidian/profile/dialogs.ts";

export const profileDialogHost = (app: App): ProfileDialogHost => ({
  app,
  installedStyles,
});

export const interactiveCreation = (app: App): InteractiveCreationPorts =>
  creationPorts(profileDialogHost(app), { recoveryApp: app });
