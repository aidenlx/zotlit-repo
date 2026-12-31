import { Effect } from "effect";
import type { App } from "obsidian";

import type { InteractiveCreationPorts } from "@zotlit/notes/obsidian/note-feature/creation-view.ts";
import { createProfileDialog } from "@zotlit/notes/obsidian/profile/dialogs.ts";

const installedStyles = Effect.succeed([]);

export const mobileCreation = (app: App): InteractiveCreationPorts => ({
  app,
  installedStyles,
  createProfile: (options) =>
    createProfileDialog({ app, installedStyles }, options),
  importProfile: undefined,
  recoveryApp: undefined,
});
