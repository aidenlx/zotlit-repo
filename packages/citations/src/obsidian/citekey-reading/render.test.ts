// @vitest-environment happy-dom
import { scanElement, scanNote } from "#worker/citation-index/scan-note.ts";
function sectionCitations(root: HTMLElement, text = root.textContent ?? "") {
  const section = renderedSection(root, text);
  return section.place(scanElement(section.input));
}

import { describe, expect, it } from "vitest";

import { lookupForWorks } from "@zotlit/zotero-reads/__fixtures__/citation-lookup.ts";

import { plainSection, replaceCitations, renderedSection } from "./render.ts";

import { rendered } from "#__fixtures__/citation-text.ts";
import {
  readingKey,
  citationContent,
  citationElement,
} from "#obsidian/citation-text/present.ts";
import { readingSource } from "#obsidian/citation-text/reading-source.ts";

const unread = {
  lookup: lookupForWorks(new Map()),
  entrySerials: false,
  summaries: new Map<string, string>(),
  literalWorks: new Map<string, string>(),
};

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
    expect(
      sectionCitations(root, "`@inline` $@math$ and @real").map(
        (citation) => citation.source,
      ),
    ).toEqual(["@real"]);
  });

  it("leaves a wikilink to Obsidian", () => {
    const root = section(
      '<p><a class="internal-link" href="#">@doe2024</a> and @doe2024</p>',
    );
    expect(sectionCitations(root, "[[@doe2024]] and @doe2024")).toHaveLength(1);
  });

  it.each<[markdown: string, html: string]>([
    ["[*see* @a, p. 1]", "[<em>see</em> @a, p. 1]"],
    ["[see @a, **not** @b]", "[see @a, <strong>not</strong> @b]"],
    ["[***see*** @a]", "[<strong><em>see</em></strong> @a]"],
    ["[where $x < y$ in @a]", '[where <span class="math">x</span> in @a]'],
    ["[`grep` in @a]", "[<code>grep</code> in @a]"],
    [
      "[see [the *paper*](https://example.org/a) and @a]",
      '[see <a class="external-link">the <em>paper</em></a> and @a]',
    ],
    ["@a [see *also* p. 3]", "@a [see <em>also</em> p. 3]"],
    ["[*see* @a]", "[<em>cf.</em> @a]"],
    ["[*see* the @a]", "[<em>see</em> @a]"],
    [
      "[see [[a/Note#One]] @a]",
      '[see <a class="internal-link" data-href="a/Note#One">a/Note &gt; One</a> @a]',
    ],
    [
      "[see [[Note\\| shown ]] @a]",
      '[see <a class="internal-link" data-href="Note" aria-label="Note">shown</a> @a]',
    ],
    [
      "[see [[Note|other]] @a]",
      '[see <a class="internal-link" data-href="Note" aria-label="Note">shown</a> @a]',
    ],
    [
      "[see [the *note*](My%20Note.md) @a]",
      '[see <a class="internal-link" data-href="My Note.md">the <em>note</em></a> @a]',
    ],
    [
      "[see ==a *b*== and ==🔴c== @a]",
      '[see <mark data-highlight="">a <em>b</em></mark> and <mark data-highlight="red">c</mark> @a]',
    ],
  ])("matches %s with its rendered nodes %s", (markdown, html) => {
    const [citation] = sectionCitations(
      section(`<p>Blah ${html}.</p>`),
      markdown,
    );
    const formatted = new Map([
      [markdown, [{ start: 0, text: rendered(markdown), serials: [] }]],
    ]);
    expect(
      citation && citationContent(citation, { ...unread, formatted })?.text,
    ).toEqual(rendered(markdown));
  });

  it("places citations whose affix contains an embed or footnote reference", () => {
    const root = section(
      '<p>[see <span class="internal-embed">Note</span> @a] and [@b<sup class="footnote-ref">1</sup>]</p>',
    );
    expect(
      sectionCitations(root, "[see ![[Note]] @a] and [@b[^1]]").map(
        (c) => c.source,
      ),
    ).toEqual(["[see ![[Note]] @a]", "[@b[^1]]"]);
  });

  it("reads the citations of nested elements in the order of the note", () => {
    const root = section("<p><em>[@a]</em> and [@b] and <em>@c</em></p>");
    expect(
      sectionCitations(root, "*[@a]* and [@b] and *@c*").map(
        ({ source }) => source,
      ),
    ).toEqual(["[@a]", "[@b]", "@c"]);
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

  it("replaces a citation with markup and gives its nodes", () => {
    const root = section("<p>One [<em>see</em> @a] two.</p>");
    const emphasis = root.querySelector("em");
    const replacement = citationElement(document, "");
    replaceCitations(
      sectionCitations(root),
      (_citation, _index, renderedNodes) => {
        replacement.append(...renderedNodes);
        return replacement;
      },
    );
    expect([...root.querySelector("p")!.children]).toEqual([replacement]);
    expect(replacement.firstElementChild).toBe(emphasis);
    expect(sectionCitations(replacement)).toHaveLength(1);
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

it.each([
  ["| h |\n|---|\n| [@b] |", "<table><tr><td>[@b]</td></tr></table>"],
  ["> [!note]\n> [@b]", '<div class="callout"><p>[@b]</p></div>'],
  ["- [@b]", "<ul><li>[@b]</li></ul>"],
  ["[see *this* @b]", "<p>[see <em>this</em> @b]</p>"],
])("places a worker group in %s", (source, html) => {
  const root = section(html);
  const node = document.createTextNode("formatted");
  replaceCitations(sectionCitations(root, source), () => node);
  expect(root.contains(node)).toBe(true);
});
it("leaves an indexed HTML block alone", () => {
  const source = "<div>[@b]</div>";
  expect(scanNote(source).citations).toHaveLength(1);
  expect(sectionCitations(section(source), source)).toEqual([]);
});

it("places repeated keys at their source occurrences after an escape", () => {
  const root = section("<p>@key then @key</p><p>Again @key</p>");
  const citations = sectionCitations(root, "\\@key then @key\n\nAgain @key");
  expect(
    citations.map(({ from, to }) => [from.node, from.offset, to.offset]),
  ).toEqual([
    [root.firstElementChild!.firstChild, 10, 14],
    [root.lastElementChild!.firstChild, 6, 10],
  ]);
});

it("counts an automatic URL and an escaped marker before a real citation", () => {
  const el = section(
    '<p><a class="external-link" href="https://medium.com/@user/x">https://medium.com/@user/x</a> Escaped @key then @key</p>',
  );
  const [citation] = sectionCitations(
    el,
    "https://medium.com/@user/x Escaped \\@key then @key",
  );
  expect(citation?.from.offset).toBe(" Escaped @key then ".length);
});

it("reads the root embed while excluding its nested embed", () => {
  const root = section('<p>[@a] <span class="internal-embed">[@b]</span></p>');
  root.className = "internal-embed";
  expect(sectionCitations(root, "[@a] ![[note]]").map((c) => c.source)).toEqual(
    ["[@a]"],
  );
});
it("looks up a smart double quote by its straight source quote", () => {
  const keys = [{ citekey: "a" }];
  expect(readingKey({ display: "[“see” @a]", keys }, false)).toBe(
    readingKey({ display: '["see" @a]', keys }, false),
  );
});
it("keeps two citation keys apart that differ by an underscore", () => {
  const key = (citekey: string) =>
    readingKey({ display: `[@${citekey}]`, keys: [{ citekey }] }, false);
  expect(key("smith_2020")).not.toBe(key("smith2020"));
});
it("replaces one citation across different parents", () => {
  const root = section("<p><em>before [see</em> @a] after</p>");
  const replacement = document.createTextNode("A");
  replaceCitations(
    sectionCitations(root, "before [see @a] after"),
    () => replacement,
  );
  expect(root.contains(replacement)).toBe(true);
});

it("keeps direct citation offsets when Obsidian retains a trailing space", () => {
  const source = "  See [@a] \n\n";
  const root = section("<p>  See [@a] </p>");
  const record = readingSource(source, scanNote(source).citations);
  const direct = plainSection(root, record.range(0, 0), record);
  expect(direct?.map(({ from, to }) => [from.offset, to.offset])).toEqual([
    [6, 10],
  ]);
});
