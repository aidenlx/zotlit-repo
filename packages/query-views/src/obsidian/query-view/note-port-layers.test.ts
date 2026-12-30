import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import type { App, View, WorkspaceLeaf } from "obsidian";
import { TFile } from "obsidian";
import { expect } from "vitest";

import { layerHost } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host-app.ts";
import { MemoryWorkspace } from "@zotlit/obsidian-kit/__fixtures__/obsidian-workspace.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { NoteIndex } from "@zotlit/plugin-services/obsidian/note-index/service.ts";

import { layerLiteratureNoteNavigation } from "./note-port-layers.ts";
import { LiteratureNoteNavigation } from "./note-ports.ts";

import { layerUnreadViewServices } from "#__fixtures__/view-atoms.ts";

it.effect(
  "shows the tab that has the Item's Literature Note open, and opens the note again where the gesture asks for a tab",
  () => {
    const workspace = new MemoryWorkspace({ layoutReady: true });
    const note = Object.assign(new TFile(), { path: "Papers/Study.md" });
    const tab: WorkspaceLeaf = Object.assign(
      workspace.openLeaf("markdown", stubService<View>("View", {})),
      {
        getViewState: () => ({ type: "markdown", state: { file: note.path } }),
      },
    );
    return Effect.gen(function* () {
      const navigation = yield* LiteratureNoteNavigation;
      yield* navigation.openItem("ABCD2345", false);
      expect(workspace.activated).toEqual([tab]);
      expect(workspace.opened).toEqual([]);
      yield* navigation.openItem("ABCD2345", "tab");
      expect(workspace.opened).toMatchObject([
        { linktext: note.path, newLeaf: "tab" },
      ]);
    }).pipe(
      Effect.provide(
        layerLiteratureNoteNavigation({
          app: stubService<App>("App", {}),
          installedStyles: Effect.succeed([]),
          createProfile: () => Effect.undefined,
          importProfile: () => Effect.undefined,
          recoveryApp: undefined,
        }).pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              layerUnreadViewServices,
              layerHost({ workspace }),
              Layer.mock(NoteIndex, {
                whenIndexed: Effect.void,
                getNotesByItemKey: () => Effect.succeed([note]),
              }),
            ),
          ),
        ),
      ),
    );
  },
);
