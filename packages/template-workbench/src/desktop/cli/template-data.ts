import { Context } from "effect";

import {
  readNoteContext,
  readTemplateData,
} from "@zotlit/notes/obsidian/template/data.ts";

export const TemplateDataRead = Context.Reference<typeof readTemplateData>(
  "zotlit/template-workbench/cli/TemplateDataRead",
  { defaultValue: () => readTemplateData },
);

export const NoteContextRead = Context.Reference<typeof readNoteContext>(
  "zotlit/template-workbench/cli/NoteContextRead",
  { defaultValue: () => readNoteContext },
);
