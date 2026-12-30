import { Context } from "effect";

import { readTemplateData } from "@zotlit/notes/obsidian/template/data.ts";

export const TemplateDataRead = Context.Reference<typeof readTemplateData>(
  "zotlit/template-workbench/cli/TemplateDataRead",
  { defaultValue: () => readTemplateData },
);
