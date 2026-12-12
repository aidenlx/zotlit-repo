import type { RuleTester } from "oxlint/plugins-dev";

type Rule = Parameters<RuleTester["run"]>[1];

interface JsxNode {
  readonly type: string;
  readonly parent?: JsxNode | null;
}

const JSX = /^JSX/u;

export const VANILLA_DOM =
  "The Annotation Marks and the Creation Toolbar are vanilla DOM: PDF.js reset() removes the page layers on each zoom and page recycle, so a Preact tree there flickers or leaks its root (apps/obsidian/docs/adr/0085-pdf-annotation-marks-and-creation-toolbar-are-vanilla-dom.md). Patch the DOM, or give the Mark Popup a variant through MarkPopupHost (mark-popup-host.ts), which owns the one Preact root of the reader.";

export const vanillaDom: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Forbid JSX in the files of the Annotation Marks and the Creation Toolbar, which are vanilla DOM.",
    },
    messages: { jsx: VANILLA_DOM },
    schema: [],
  },
  create(context) {
    const report = (node: JsxNode) => {
      if (!JSX.test(node.parent?.type ?? ""))
        context.report({ node: node as never, messageId: "jsx" });
    };
    return { JSXElement: report, JSXFragment: report };
  },
};

const plugin: { meta: { name: string }; rules: Record<string, Rule> } = {
  meta: { name: "zotlit-annotations" },
  rules: { "vanilla-dom": vanillaDom },
};

export default plugin;
