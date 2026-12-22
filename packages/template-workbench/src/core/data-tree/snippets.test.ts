import { describe, expect, it } from "vitest";

import type {
  DisplayNode,
  DisplayValueType,
  PathSegment,
} from "./display-tree.ts";
import { formatPath } from "./display-tree.ts";
import { buildDisplayTree } from "./display-tree.ts";
import type { SnippetKind } from "./snippets.ts";
import { renderSnippet, snippetKindsFor, snippetResult } from "./snippets.ts";
import { withText } from "./test-records.ts";

function value(
  path: PathSegment[],
  valueType: DisplayValueType,
  raw: unknown,
): DisplayNode {
  return {
    kind: "value",
    path,
    key: formatPath(path),
    label: String(path.at(-1)),
    valueType,
    value: raw,
    expandable: valueType === "array" || valueType === "object",
  };
}

function helper(path: PathSegment[]): DisplayNode {
  return {
    kind: "helper",
    path,
    key: formatPath(path),
    label: String(path.at(-1)),
    signatureHint: "ƒ(alias?, subpath?)",
    evaluated: "[[note]]",
  };
}

const tag = { name: "physics", toString: () => "physics" };

describe("snippetKindsFor", () => {
  it("offers output + if-present for a scalar leaf", () => {
    expect(snippetKindsFor(value(["title"], "string", "A"))).toEqual([
      "output",
      "if-present",
    ]);
  });

  it("offers joined, then loop, for arrays whose elements stringify meaningfully", () => {
    expect(snippetKindsFor(value(["tags"], "array", ["a", "b"]))).toEqual([
      "joined",
      "loop",
    ]);
    expect(snippetKindsFor(value(["tags"], "array", [tag]))).toEqual([
      "joined",
      "loop",
    ]);
  });

  it("drops joined for arrays of plain objects (would only yield [object Object])", () => {
    expect(snippetKindsFor(value(["lines"], "array", [{ text: "x" }]))).toEqual(
      ["loop"],
    );
  });
});

describe("renderSnippet — output", () => {
  it("interpolates a scalar in each engine's delimiters", () => {
    const node = value(["title"], "string", "A");
    expect(renderSnippet(node, "liquid", "output")).toBe("{{ zt.title }}");
    expect(renderSnippet(node, "eta", "output")).toBe("<%= zt.title %>");
  });

  it("uses Liquid auto-invoke but explicit Eta call for helpers", () => {
    const node = helper(["noteLink"]);
    expect(renderSnippet(node, "liquid", "output")).toBe("{{ zt.noteLink }}");
    expect(renderSnippet(node, "eta", "output")).toBe("<%= zt.noteLink() %>");
  });

  it("wraps a backlink in a Markdown link", () => {
    const node = value(
      ["backlink"],
      "string",
      "zotero://open/library/items/ATTX2345?annotation=ANNX2345&page=4",
    );
    expect(renderSnippet(node, "liquid", "output")).toBe(
      "[Zotero]({{ zt.backlink }})",
    );
    expect(renderSnippet(node, "eta", "output")).toBe(
      "[Zotero](<%= zt.backlink %>)",
    );
    expect(renderSnippet(node, "liquid", "if-present")).toBe(
      "{% if zt.backlink %}[Zotero]({{ zt.backlink }}){% endif %}",
    );
  });

  it("brackets non-identifier and index segments in the accessor", () => {
    const node = value(["annotations", 0, "comment"], "string", "c");
    expect(renderSnippet(node, "liquid", "output")).toBe(
      "{{ zt.annotations[0].comment }}",
    );
  });
});

describe("renderSnippet — if-present", () => {
  it("guards output on truthiness in each engine", () => {
    const node = value(["abstract"], "string", "A");
    expect(renderSnippet(node, "liquid", "if-present")).toBe(
      "{% if zt.abstract %}{{ zt.abstract }}{% endif %}",
    );
    expect(renderSnippet(node, "eta", "if-present")).toBe(
      "<% if (zt.abstract) { %><%= zt.abstract %><% } %>",
    );
  });
});

describe("renderSnippet — loop", () => {
  it("puts each item on its own Markdown list line in each engine", () => {
    expect(renderSnippet(value(["tags"], "array", []), "liquid", "loop")).toBe(
      "{% for tag in zt.tags %}\n- {{ tag }}{% endfor %}",
    );
    expect(renderSnippet(value(["creators"], "array", []), "eta", "loop")).toBe(
      "<% for (const creator of zt.creators) { %>\n- <%= creator %><% } %>",
    );
  });

  it("singularizes a nested array key", () => {
    expect(
      renderSnippet(value(["extra", "lines"], "array", []), "liquid", "loop"),
    ).toBe("{% for line in zt.extra.lines %}\n- {{ line }}{% endfor %}");
  });
});

describe("a list's preview and its loop line", () => {
  it("pass over a property no item has a value for", () => {
    const [node] = buildDisplayTree(
      {
        items: [
          { abstract: "", title: "Why Most Findings Are False" },
          { abstract: null, title: "Ten Simple Rules" },
        ],
      },
      { expanded: new Set() },
    );
    expect(node).toMatchObject({
      preview: "Why Most Findings Are False, Ten Simple Rules",
    });
    expect(renderSnippet(node!, "liquid", "loop")).toBe(
      "{% for item in zt.items %}{% if item.title != blank %}\n- {{ item.title }}{% endif %}{% endfor %}",
    );
  });

  it("prefer a property that reads as text for every item", () => {
    const [node] = buildDisplayTree(
      {
        lines: [
          { a: { nested: true }, b: "first" },
          { a: "second", b: "third" },
        ],
      },
      { expanded: new Set() },
    );
    expect(renderSnippet(node!, "liquid", "loop")).toBe(
      "{% for line in zt.lines %}{% if line.b != blank %}\n- {{ line.b }}{% endif %}{% endfor %}",
    );
  });
});

describe("renderSnippet — joined", () => {
  it("joins with a comma in each engine", () => {
    const node = value(["tags"], "array", ["a"]);
    expect(renderSnippet(node, "liquid", "joined")).toBe(
      '{{ zt.tags | join: ", " }}',
    );
    expect(renderSnippet(node, "eta", "joined")).toBe(
      '<%= zt.tags.join(", ") %>',
    );
  });
});

function listProperty(list: PathSegment[], property: string): DisplayNode {
  return {
    kind: "list-property",
    path: [...list, property],
    key: `${formatPath(list)}[].${property}`,
    label: property,
    list,
    property,
    values: ["Rivera", "Chen"],
    preview: "Rivera, Chen",
  };
}

describe("list snippets never use an item index", () => {
  const authors = value(["authors"], "array", [tag, tag]);
  const family = listProperty(["authors"], "family");

  it("quotes a property name that is not an identifier", () => {
    const node = listProperty(["attachments"], "file-name");
    expect(renderSnippet(node, "liquid", "joined")).toBe(
      '{{ zt.attachments | map: "file-name" | where_exp: "value", "value != blank" | join: ", " }}',
    );
    expect(renderSnippet(node, "eta", "loop")).toBe(
      '<% for (const attachment of zt.attachments) { %><% if (attachment["file-name"] != null && attachment["file-name"] !== false && String(attachment["file-name"]).trim() !== "") { %>\n- <%= attachment["file-name"] %><% } %><% } %>',
    );
  });

  it("has no index in any form a list or a list property offers", () => {
    for (const node of [authors, family])
      for (const engine of ["liquid", "eta"] as const)
        for (const kind of snippetKindsFor(node))
          expect(renderSnippet(node, engine, kind)).not.toMatch(/\[\d+\]/);
  });
});

describe("snippetResult", () => {
  const fieldResult = (subject: DisplayNode, kind?: SnippetKind) =>
    snippetResult(subject, kind ?? snippetKindsFor(subject)[0]!);
  const node = (data: Record<string, unknown>) =>
    buildDisplayTree(data, { expanded: new Set() })[0]!;

  it("gives what a field writes into the note for this item", () => {
    expect(fieldResult(node({ title: "Linked notes in practice" }))).toBe(
      "Linked notes in practice",
    );
    expect(fieldResult(node({ year: 2024 }))).toBe("2024");
    expect(fieldResult(node({ backlink: "zotero://select/items/1_ABC" }))).toBe(
      "[Zotero](zotero://select/items/1_ABC)",
    );
  });

  it("gives a list in one line, or one Markdown list line per item", () => {
    const { authors, family } = resultShape();
    expect(fieldResult(authors)).toBe("Mara Rivera, Li Chen");
    expect(fieldResult(authors, "loop")).toBe("- Mara Rivera\n- Li Chen");
    expect(fieldResult(family)).toBe("Rivera, Chen");
    expect(fieldResult(family, "loop")).toBe("- Rivera\n- Chen");
  });

  it("gives nothing for a field this item has no value for", () => {
    expect(fieldResult(node({ abstract: "" }))).toBeNull();
    expect(fieldResult(node({ abstract: null }))).toBeNull();
    expect(fieldResult(node({ tags: [] }))).toBeNull();
  });
});

function resultShape(): { authors: DisplayNode; family: DisplayNode } {
  const [authors] = buildDisplayTree(
    {
      authors: [
        withText({ family: "Rivera", given: "Mara" }, "Mara Rivera"),
        withText({ family: "Chen", given: "Li" }, "Li Chen"),
      ],
    },
    { expanded: new Set(["authors"]), lists: "shape" },
  );
  if (authors?.kind !== "value" || !authors.children) throw new Error("shape");
  return { authors, family: authors.children[0]! };
}

describe("a list reads the same in its row and in its result", () => {
  const shape = (data: Record<string, unknown>) => {
    const [list] = buildDisplayTree(data, {
      expanded: new Set(Object.keys(data)),
      lists: "shape",
    });
    if (list?.kind !== "value") throw new Error("list");
    return list;
  };

  it("reads a helper on the line by what it returns", () => {
    const list = shape({
      files: [{ name: () => "a.pdf" }, { name: () => "b.pdf" }],
    });
    expect(list.preview).toBe("a.pdf, b.pdf");
    expect(snippetResult(list, "loop")).toBe("- a.pdf\n- b.pdf");
  });

  it("links a backlink in each line of a list property's loop", () => {
    const list = shape({
      annotations: [
        { backlink: "zotero://open/1", text: "One" },
        { backlink: "zotero://open/2", text: "Two" },
      ],
    });
    const backlink = list.children!.find((node) => node.label === "backlink")!;
    expect(snippetKindsFor(backlink)).toEqual(["loop"]);
    expect(renderSnippet(backlink, "liquid", "loop")).toBe(
      "{% for annotation in zt.annotations %}{% if annotation.backlink != blank %}\n- [Zotero]({{ annotation.backlink }}){% endif %}{% endfor %}",
    );
    expect(renderSnippet(backlink, "eta", "loop")).toBe(
      '<% for (const annotation of zt.annotations) { %><% if (annotation.backlink != null && annotation.backlink !== false && String(annotation.backlink).trim() !== "") { %>\n- [Zotero](<%= annotation.backlink %>)<% } %><% } %>',
    );
    expect(snippetResult(backlink, "loop")).toBe(
      "- [Zotero](zotero://open/1)\n- [Zotero](zotero://open/2)",
    );
  });
});
