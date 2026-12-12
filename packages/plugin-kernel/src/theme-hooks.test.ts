import { expect, it } from "vitest";

import { themeAttribute, themeHook, themeProperty } from "./theme-hooks.ts";

const names = (registry: Readonly<Record<string, string>>) =>
  Object.values(registry).toSorted((a, b) => a.localeCompare(b));

it("promises each public class by its literal name", () => {
  expect(names(themeHook)).toEqual([
    "zt-annot-comment-field",
    "zt-annot-conflict",
    "zt-annot-draft",
    "zt-annot-lock",
    "zt-chooser",
    "zt-chooser-trigger",
    "zt-citation",
    "zt-citation-key",
    "zt-citation-key-ambiguous",
    "zt-citation-key-partially-unresolved",
    "zt-citation-key-pending",
    "zt-citation-key-unresolved",
    "zt-entry-serial",
    "zt-literature-note-link",
    "zt-pdf-annotation-handle",
    "zt-pdf-annotation-highlight",
    "zt-pdf-annotation-mark",
    "zt-pdf-annotation-note-crease",
    "zt-pdf-annotation-note-fill",
    "zt-pdf-annotation-note-icon",
    "zt-pdf-annotation-overlay",
    "zt-pdf-annotation-selection-outline",
    "zt-pdf-capability",
    "zt-pdf-capture-rect",
    "zt-pdf-comment-sheet",
    "zt-pdf-creation-toolbar",
    "zt-pdf-live-stroke",
    "zt-pdf-mark-popup",
    "zt-pdf-pending-stroke",
    "zt-pdf-text-draft",
    "zt-pdf-tool",
    "zt-query-toolbar-button",
    "zt-signature-hint",
    "zt-template-comment",
    "zt-template-delimiter",
    "zt-template-editor",
    "zt-template-filter",
    "zt-template-frontmatter",
    "zt-template-hover",
    "zt-template-invalid",
    "zt-template-keyword",
    "zt-template-markdown-list-marker",
    "zt-template-markdown-marker",
    "zt-template-operator",
    "zt-template-property",
    "zt-template-punctuation",
    "zt-template-regexp",
    "zt-template-string",
    "zt-template-value",
    "zt-template-variable",
  ]);
});

it("promises each public custom property by its literal name", () => {
  expect(names(themeProperty)).toEqual([
    "--zt-graph-citation-link-color",
    "--zt-graph-cited-work-node-color",
    "--zt-graph-literature-note-color",
  ]);
});

it("promises each public data attribute by its literal name", () => {
  expect(names(themeAttribute)).toEqual(["data-zt-inking"]);
});
