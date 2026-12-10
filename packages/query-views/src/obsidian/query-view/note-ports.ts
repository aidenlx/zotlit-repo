import type { Effect, Option } from "effect";
import { Context } from "effect";
import type { PaneType, TFile } from "obsidian";

import type { Item } from "@zotlit/db";
import type {
  OpenLinkFailed,
  RevealLeafFailed,
} from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import type { ViewServices } from "@zotlit/obsidian-kit/view-atoms.ts";

import type { LiteratureNoteLink, NoteCreationFailure } from "./table-notes.ts";

export class LiteratureNoteNavigation extends Context.Service<
  LiteratureNoteNavigation,
  {
    readonly open: (
      note: LiteratureNoteLink,
      newLeaf: PaneType | boolean,
    ) => Effect.Effect<void, OpenLinkFailed>;
    readonly openItem: (
      indexedKey: string,
      pane: PaneType | boolean,
    ) => Effect.Effect<
      void,
      NoteCreationFailure | OpenLinkFailed | RevealLeafFailed,
      ViewServices
    >;
    readonly create: Option.Option<
      (
        item: Item,
      ) => Effect.Effect<TFile | null, NoteCreationFailure, ViewServices>
    >;
  }
>()("zotlit/query-views/LiteratureNoteNavigation") {}

export class NoteReplacedKeys extends Context.Service<
  NoteReplacedKeys,
  {
    readonly replacedKeys: (file: TFile) => Effect.Effect<ReadonlySet<string>>;
  }
>()("zotlit/query-views/NoteReplacedKeys") {}

declare module "@zotlit/obsidian-kit/view-atoms.ts" {
  interface ViewServiceRegistry {
    NoteReplacedKeys: NoteReplacedKeys;
  }
}
