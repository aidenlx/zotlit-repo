import type { EditorState } from "@codemirror/state";

export const tokenClassNodeProp = {};

export function syntaxTree(state: EditorState) {
  return {
    length: state.doc.length,
    iterate: ({
      from,
      to,
      enter,
    }: {
      from: number;
      to: number;
      enter: (node: object) => void;
    }) => {
      for (const node of hypermdTokens(state.doc.toString())) {
        if (node.to < from || node.from > to) continue;
        enter({
          ...node,
          type: {
            prop: (property: unknown) =>
              property === tokenClassNodeProp ? node.classes : undefined,
          },
        });
      }
    },
  };
}

const BRACKET = "formatting formatting-link link";
const PAREN = "formatting formatting-link-string string url";

function hypermdTokens(
  text: string,
): { from: number; to: number; classes: string }[] {
  const nodes: { from: number; to: number; classes: string }[] = [];
  let at = 0;
  const push = (to: number, classes: string): void => {
    const last = nodes.at(-1);
    if (to <= at) return;
    if (last?.to === at && last.classes === classes) last.to = to;
    else nodes.push({ from: at, to, classes });
    at = to;
  };
  while (at < text.length) {
    if (text[at] === "`") {
      const close = text.indexOf("`", at + 1);
      push(close === -1 ? text.length : close + 1, "inline-code");
      continue;
    }
    if (text[at] !== "[") {
      at++;
      continue;
    }
    let depth = 0;
    let close = -1;
    for (let index = at + 1; index < text.length && close === -1; index++) {
      if (text[index] === "[") depth++;
      else if (text[index] === "]" && depth-- === 0) close = index;
    }
    if (close === -1) {
      at++;
      continue;
    }
    push(at + 1, BRACKET);
    push(close, "link");
    push(close + 1, BRACKET);
    const end = text.indexOf(")", at);
    if (text[at] !== "(" || end === -1) continue;
    push(at + 1, PAREN);
    push(end, "string url");
    push(end + 1, PAREN);
  }
  return nodes;
}
