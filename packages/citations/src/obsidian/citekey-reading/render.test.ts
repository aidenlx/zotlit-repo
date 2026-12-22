// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";

import { replaceCitations, sectionCitations } from "./render.ts";

import { citationElement } from "#obsidian/citation-text/present.ts";

function section(html: string): HTMLElement {
  const root = document.createElement("div");
  root.innerHTML = html;
  return root;
}

describe("sectionCitations", () => {
  it("reads a cluster whole and a bare key on its own", () => {
    expect(
      sectionCitations(section("<p>Blah [see @a, p. 3; @b] and @c.</p>")).map(
        (citation) => citation.source,
      ),
    ).toEqual(["[see @a, p. 3; @b]", "@c"]);
  });

  it("leaves code blocks, inline code, and math alone", () => {
    const root = section(
      "<pre><code>@fenced</code></pre>" +
        "<p>text <code>@inline</code> and " +
        '<span class="math">@math</span> and @real</p>',
    );
    expect(sectionCitations(root).map((citation) => citation.source)).toEqual([
      "@real",
    ]);
  });

  it("leaves a wikilink to Obsidian", () => {
    const root = section(
      '<p><a class="internal-link" href="#">@doe2024</a> and @doe2024</p>',
    );
    expect(sectionCitations(root)).toHaveLength(1);
  });

  it("keeps each key at its offset within the citation's own source", () => {
    const [citation] = sectionCitations(section("<p>x [see @a; @b] y</p>"));
    expect(citation?.keys).toEqual([
      { citekey: "a", start: 5, end: 7 },
      { citekey: "b", start: 9, end: 11 },
    ]);
  });
});

describe("replaceCitations", () => {
  it("replaces every citation of one text node", () => {
    const root = section("<p>Blah [see @a; @b] and @c said so.</p>");
    const nodes = new Map<string, HTMLElement>();
    replaceCitations(sectionCitations(root), (citation) => {
      const replacement = citationElement(
        document,
        citation.keys.map((key) => key.citekey).join("+"),
      );
      nodes.set(citation.source, replacement);
      return replacement;
    });
    expect([...root.querySelectorAll("span")]).toEqual([
      nodes.get("[see @a; @b]"),
      nodes.get("@c"),
    ]);
    expect(sectionCitations(root)).toEqual([]);
  });

  it("keeps the text nodes that surround a citation", () => {
    const root = section("<p>before @a after</p>");
    const original = root.querySelector("p")!.firstChild!;
    const replacement = citationElement(document, "a");
    replaceCitations(sectionCitations(root), () => replacement);
    expect(root.querySelector("p")!.firstChild).toBe(original);
    expect(replacement.previousSibling?.nodeType).toBe(Node.TEXT_NODE);
    expect(replacement.nextSibling?.nodeType).toBe(Node.TEXT_NODE);
    expect(root.querySelector("p")!.children).toHaveLength(1);
  });

  it("leaves a citation the formatter has no answer for", () => {
    const root = section("<p>@a and @b</p>");
    const replacement = citationElement(document, "!");
    replaceCitations(sectionCitations(root), (citation) =>
      citation.source === "@a" ? replacement : null,
    );
    expect(root.querySelector("span")).toBe(replacement);
    expect(sectionCitations(root).map((citation) => citation.source)).toEqual([
      "@b",
    ]);
  });
});
