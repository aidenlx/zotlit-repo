import type { RuleTester } from "oxlint/plugins-dev";

type Rule = Parameters<RuleTester["run"]>[1];

interface JsxNode {
  readonly type: string;
  readonly parent?: JsxNode | null;
}

const JSX = /^JSX/u;

export const VANILLA_DOM =
  "The files that draw into the page layers of PDF.js use vanilla DOM: PDF.js reset() removes the page layers on each zoom and page recycle, so a Preact tree there flickers or leaks its root. Patch the DOM here. Put a panel, a card or a list in a module of its own: ZotLit may have one Preact root in each content node that the reader gives it.";

export const vanillaDom: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Forbid JSX in the files that draw into the page layers of PDF.js, which use vanilla DOM.",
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
