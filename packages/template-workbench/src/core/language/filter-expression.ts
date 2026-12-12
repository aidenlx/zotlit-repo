import { closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { LRLanguage, syntaxTree } from "@codemirror/language";
import type { Extension, Range } from "@codemirror/state";
import { Prec } from "@codemirror/state";
import { Decoration, EditorView, keymap } from "@codemirror/view";
import type { Tree } from "@lezer/common";
import { highlightTree, styleTags } from "@lezer/highlight";

import type { ExpressionSyntaxNode } from "@zotlit/filter-expression/editor";
import { expressionTree, parser } from "@zotlit/filter-expression/editor";

import { decorationLayer, gapsAround } from "./decorations.ts";
import { expressionClasses, expressionTag } from "./expression-tokens.ts";
import { templateHighlighter } from "./highlight.ts";
import type { Span } from "./span.ts";

const pairedSymbols = ["(", "[", '"', "'"];

export const filterExpressionLanguage = LRLanguage.define({
  name: "filter-expression",
  parser: parser.configure({
    props: [
      styleTags({
        "Identifier PropertyName": expressionTag.name,
        "String/...": expressionTag.string,
        RegExp: expressionTag.regexp,
        RealNumber: expressionTag.number,
        "BooleanLiteral NullLiteral": expressionTag.literal,
        'Equality Relation "||" "&&" "!" "+" "-" "*" "/" "%"':
          expressionTag.operator,
        '"(" ")" "[" "]"': expressionTag.bracket,
        '"," "."': expressionTag.punctuation,
      }),
    ],
  }),
  languageData: {
    closeBrackets: { brackets: pairedSymbols, before: ")]," },
  },
});

function callees(tree: Tree): Span[] {
  const names: Span[] = [];
  expressionTree(tree).iterate({
    enter(node) {
      if (node.name !== "Call") return;
      const callee = node.node.firstChild;
      const name = callee?.name === "ObjectAccess" ? callee.lastChild : callee;
      if (name && (name.name === "Identifier" || name.name === "PropertyName"))
        names.push({ from: name.from, to: name.to });
    },
  });
  return names.sort((a, b) => a.from - b.from);
}

export function highlightFilterExpression(
  tree: Tree,
  put: (from: number, to: number, classes: string) => void,
): void {
  const names = callees(tree);
  const tokens: (Span & { classes: string })[] = names.map((name) => ({
    ...name,
    classes: expressionClasses("callee"),
  }));
  highlightTree(tree, templateHighlighter, (from, to, classes) =>
    gapsAround({ from, to }, names, (start, end) =>
      tokens.push({ from: start, to: end, classes }),
    ),
  );
  for (const token of tokens.sort((a, b) => a.from - b.from))
    put(token.from, token.to, token.classes);
}

export const filterExpressionHighlighting = decorationLayer(
  (view) => {
    const marks: Range<Decoration>[] = [];
    highlightFilterExpression(syntaxTree(view.state), (from, to, classes) => {
      marks.push(Decoration.mark({ class: classes }).range(from, to));
    });
    return Decoration.set(marks);
  },
  {
    rebuild: (update) =>
      update.docChanged ||
      syntaxTree(update.state) !== syntaxTree(update.startState),
  },
);

const literalSymbols = Prec.high(
  // oxlint-disable-next-line max-params -- CodeMirror inputHandler signature.
  EditorView.inputHandler.of((view, from, to, text, insert) => {
    if (from !== to || view.compositionStarted || !pairedSymbols.includes(text))
      return false;
    const { state } = view;
    let node: ExpressionSyntaxNode | null = expressionTree(
      syntaxTree(state),
    ).resolveInner(from, -1);
    while (node && node.name !== "String" && node.name !== "RegExp")
      node = node.parent;
    if (
      !node ||
      from >= node.to ||
      state.sliceDoc(node.from, node.from + 1) === text
    )
      return false;
    view.dispatch(insert());
    return true;
  }),
);

export const filterExpressionPairing: Extension = [
  literalSymbols,
  closeBrackets(),
  keymap.of(closeBracketsKeymap),
];
