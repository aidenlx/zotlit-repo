import { Effect, Layer, Option } from "effect";

import type { InteractiveCreationPorts } from "@zotlit/notes/desktop/note-feature/creation-view.ts";
import { createNoteInteractively } from "@zotlit/notes/desktop/note-feature/creation-view.ts";
import { NoteFeature } from "@zotlit/notes/desktop/note-feature/service.ts";
import { Workspace } from "@zotlit/obsidian-kit/obsidian-workspace.ts";

import {
  LiteratureNoteNavigation,
  NoteReplacedKeys,
} from "#obsidian/query-view/note-ports.ts";

export const layerLiteratureNoteNavigation = (
  creation: InteractiveCreationPorts,
) =>
  Layer.effect(
    LiteratureNoteNavigation,
    Effect.map(Workspace, (workspace) =>
      LiteratureNoteNavigation.of({
        open: Effect.fn("LiteratureNoteNavigation.open")((note, newLeaf) =>
          workspace.openLinkText(note.path, "", { newLeaf }),
        ),
        create: Option.some(
          Effect.fn("LiteratureNoteNavigation.create")((item) =>
            createNoteInteractively(creation, item),
          ),
        ),
      }),
    ),
  );

export const layerNoteReplacedKeys = Layer.effect(
  NoteReplacedKeys,
  Effect.map(NoteFeature, (noteFeature) =>
    NoteReplacedKeys.of({
      replacedKeys: Effect.fn("NoteReplacedKeys.replacedKeys")((file) =>
        noteFeature.replacedKeys(file),
      ),
    }),
  ),
);
