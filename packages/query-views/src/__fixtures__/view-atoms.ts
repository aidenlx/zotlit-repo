import { Layer } from "effect";

import { layerUnreadViewServices as layerUnreadNoteViewServices } from "@zotlit/notes/__fixtures__/view-atoms.ts";

import { QueryService } from "#obsidian/item-query/service.ts";
import { NoteReplacedKeys } from "#obsidian/query-view/note-ports.ts";

export const layerUnreadViewServices = Layer.mergeAll(
  layerUnreadNoteViewServices,
  Layer.mock(QueryService, {}),
  Layer.mock(NoteReplacedKeys, {}),
);
