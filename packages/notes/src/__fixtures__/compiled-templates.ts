import { fixedLoad } from "@zotlit/plugin-kernel/__fixtures__/graph-built.ts";

import type { CompiledTemplates } from "#obsidian/template/service.ts";

export const compiledTemplates = (
  found: Partial<CompiledTemplates> = {},
): CompiledTemplates => ({
  javascriptTemplatesEnabled: false,
  citation: {
    path: "templates/zotlit-citation.md",
    customized: false,
    language: "liquid",
    inertPath: null,
    compileError: null,
  },
  partials: [],
  reservedPartials: [],
  unrecognizedFiles: [],
  ...found,
});

export const templatesReady = (found?: Partial<CompiledTemplates>) =>
  fixedLoad({ state: "ready", value: compiledTemplates(found) });
