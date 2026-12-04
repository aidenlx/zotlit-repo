import { Context } from "effect";

import { readTemplateData } from "@zotlit/notes/desktop/template/data.ts";

export const TemplateDataRead = Context.Reference<typeof readTemplateData>(
  "zotlit/template-workbench/cli/TemplateDataRead",
  { defaultValue: () => readTemplateData },
);
