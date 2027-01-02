import type { BlockParser, NodeSpec } from "@lezer/markdown";

export const footnoteNode: NodeSpec = {
  name: "FootnoteDefinition",
  composite(_cx, line, indent) {
    if (line.indent < indent && line.pos < line.text.length) return false;
    line.moveBaseColumn(indent);
    return true;
  },
};

export const footnoteDefinition: BlockParser = {
  name: footnoteNode.name,
  before: "LinkReference",
  parse(cx, line) {
    if (!line.text.startsWith("[^", line.pos)) return false;
    const end = line.text.indexOf("]", line.pos + 2);
    if (end < 0 || line.text[end + 1] !== ":") return false;
    const from = cx.lineStart + line.pos;
    cx.startComposite(footnoteNode.name, line.pos, line.indent + 4);
    line.addMarker(cx.elt("FootnoteMark", from, cx.lineStart + end + 2));
    line.moveBase(end + 2);
    return null;
  },
};
