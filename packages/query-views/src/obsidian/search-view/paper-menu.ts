import type { LiteratureNotes } from "#obsidian/query-view/table-notes.ts";
import type { Effect } from "effect";
import { Context } from "effect";
import type { Menu, PaneType } from "obsidian";

import type { ViewRegistryHandle } from "@zotlit/obsidian-kit/view-atoms.ts";

export interface PaperMenuItem {
  readonly indexedKey: string;
  readonly pdf: boolean;
  readonly isStandalone: boolean;
  readonly hit?: {
    /** Null for a match with no place in a PDF. */
    readonly open: ((pane: PaneType | boolean) => void) | null;
    readonly isWithoutFile: boolean;
    readonly link: string | null;
  };
}

/** What the view gives for each menu: the view registry sits above the service graph, so the layer of the port cannot read it. */
interface PaperMenuHost {
  readonly registry: ViewRegistryHandle;
  readonly literatureNotes: Pick<LiteratureNotes, "find">;
}

/** The actions of a paper of the Search View, or of one of its matches. Query views own the port; the Library View fills it with the menu of its rows. */
export class PaperMenu extends Context.Service<
  PaperMenu,
  {
    menu(paper: PaperMenuItem, host: PaperMenuHost): Effect.Effect<Menu>;
  }
>()("zotlit/query-views/PaperMenu") {}
