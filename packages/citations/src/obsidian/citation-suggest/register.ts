import type { CitationLookup } from "#obsidian/citation-index/lookup-service.ts";
import type { CitationIndex } from "#obsidian/citation-index/service.ts";
import type { App, Plugin } from "obsidian";

import type { CitationVariant, CiteRef } from "@zotlit/db";

import "./style.css";
import type { WorkspaceShape } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import type { EffectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { ItemLookupHandle } from "@zotlit/plugin-services/obsidian/item-lookup/handle.ts";
import type { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import type { UseLedger } from "@zotlit/plugin-services/obsidian/use-ledger/service.ts";

import { CitationEditorSuggest } from "./editor-suggest.ts";
import { InsertCitationModal } from "./insert-modal.ts";

export type CitationTemplateAnswer = string | { readonly inert: string } | null;

export interface CitationTemplate {
  renderCitation(
    citations: readonly CiteRef[],
    variant: CitationVariant,
  ): CitationTemplateAnswer;
}

export interface CitationSuggestDeps {
  app: App;
  workspace: Pick<WorkspaceShape, "onEditorChange">;
  lookup: ItemLookupHandle;
  citationTemplate: CitationTemplate;
  settings: Pick<PluginSettings["Service"], "current">;
  bridge: Pick<EffectBridge, "runSync" | "runPromise" | "runPromiseExit">;
  citationLookup: Pick<CitationLookup["Service"], "read" | "current">;
  citationIndex: Pick<CitationIndex["Service"], "citedItems">;
  useLedger: Pick<UseLedger["Service"], "record">;
}

export function registerCitationSuggest(
  plugin: Pick<Plugin, "registerEditorSuggest" | "addCommand">,
  deps: CitationSuggestDeps,
): void {
  plugin.registerEditorSuggest(new CitationEditorSuggest(deps));
  plugin.addCommand({
    id: "insert-citation",
    name: m.command_insert_citation_name(),
    editorCallback: (editor, ctx) => {
      new InsertCitationModal(deps, editor, ctx.file).open();
    },
  });
  plugin.addCommand({
    id: "start-citation",
    name: m.command_start_citation_name(),
    icon: "quote",
    editorCallback: (editor) => {
      editor.replaceSelection("[@]", "input.type");
      const cursor = editor.getCursor();
      editor.setCursor({ line: cursor.line, ch: cursor.ch - 1 });
    },
  });
}
